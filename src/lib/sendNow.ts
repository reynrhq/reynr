import { readQuestion } from "./cliQuestion";
import type { UiLanguage } from "./settings";
import { isWindows, promptSession, writeSession } from "./tauri";
import { terminalText, type ReplyCli } from "./terminalText";

/** How each CLI shows that a message waits. */
const WAITING: Record<ReplyCli, RegExp> = {
  claude: /^\s*⎿\s+Queued · .+ to send now/m,
  codex: /^• Messages to be submitted after next\b/m,
  copilot: /^ {2}(?:❯| ) .*\(pending\b/m,
  omp: /^\s*Steering · \d+\s*$/m,
  agy: /^\s*press ↑ to edit queued\b/m,
};
const LINES = 40;
const end = (screen: string) => screen.split("\n").slice(-LINES);
export const messageWaits = (screen: string, cli: ReplyCli): boolean => end(screen).some((l) => WAITING[cli].test(l));

const plain = (text: string) => text.normalize("NFC").replace(/\s+/g, "");
/** What waits in Copilot, which draws several messages as one, without its spaces. */
export function copilotWaiting(screen: string): string | null {
  // The scroll bar is on the right.
  const lines = end(screen).map((l) => l.replace(/\s+┃\s*$/, ""));
  const last = lines.map((l) => l.includes("(pending")).lastIndexOf(true);
  const first = lines.slice(0, last + 1).map((l) => /^ {2}❯ /.test(l)).lastIndexOf(true);
  if (last < 0 || first < 0) return null;
  // The time is on the first line.
  const block = [lines[first].replace(/^ {2}❯ /, "").replace(/\s{2,}\d{1,2}:\d{2}(?: [AP]M)?\s*$/, ""), ...lines.slice(first + 1, last + 1)];
  return plain(block.join("\n").replace(/\(pending[^]*$/, ""));
}

/**
 * Whether Copilot has taken up `text` by itself: it is the last message and does not wait. A message that
 * was dropped is gone from the screen. The one before can have the same words, but then says that it was cancelled.
 */
export function copilotTook(screen: string, text: string): boolean {
  const lines = end(screen).map((l) => l.replace(/\s+┃\s*$/, ""));
  const first = lines.map((l) => /^ {2}❯ /.test(l)).lastIndexOf(true);
  if (first < 0) return false;
  const after = lines.slice(first + 1);
  const close = after.findIndex((l) => /^ ?▀{20,}/.test(l));
  const block = [lines[first].replace(/^ {2}❯ /, "").replace(/\s{2,}\d{1,2}:\d{2}(?: [AP]M)?\s*$/, ""), ...after.slice(0, Math.max(0, close))];
  return plain(block.join("\n")) === plain(text) && !after.some((l) => /^ ● Operation cancelled by user/.test(l));
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Has the CLI take up a waiting message at once instead of after its current step. The message is typed
 * by the daemon a moment after it was sent, so its notice is awaited. `waiting` are the messages that
 * wait: Copilot has no key for this and drops them when it is stopped, so they are sent again. Returns
 * the text that could not be sent again.
 */
export async function sendNow(
  sessionId: string,
  cli: ReplyCli,
  lang: UiLanguage,
  stillWorks: () => boolean,
  waiting: () => string[]
): Promise<string | null> {
  const waits = () => messageWaits(terminalText(sessionId), cli);
  for (let i = 0; i < 20 && !waits(); i++) await wait(100);
  // It could answer a question that has just appeared.
  if (!stillWorks() || readQuestion(terminalText(sessionId), cli)) return null;
  if (cli === "claude") {
    // Ctrl+Enter. The console of Windows does not pass that on; Ctrl+X Ctrl+S means the same. It does
    // nothing when no message waits.
    await writeSession(sessionId, isWindows() ? "\x18\x13" : "\x1b[13;5u");
    return null;
  }
  // Without a waiting message these keys would stop the work.
  if (!waits()) return null;
  if (cli !== "copilot") {
    await writeSession(sessionId, cli === "codex" ? "\x1b" : cli === "agy" ? "\x1bm" : "\r");
    return null;
  }
  const texts = waiting();
  // One that was sent in the terminal, or that is shown only in part, would be lost.
  if (texts.length === 0 || copilotWaiting(terminalText(sessionId)) !== plain(texts.join(""))) return null;
  await writeSession(sessionId, "\x03");
  // It may have taken them up just before the key. Sent again, it would do the same work twice.
  const took = () => copilotTook(terminalText(sessionId), texts.join(""));
  for (let i = 0; i < 50 && (waits() || stillWorks()); i++) {
    if (took()) return null;
    await wait(100);
  }
  if (waits() || took()) return null;
  const text = texts.join("\n\n");
  try {
    await promptSession(sessionId, text, lang, { cli });
    return null;
  } catch {
    return text;
  }
}
