import { readQuestion } from "./cliQuestion";
import { noteStoppedHelpers } from "./commandNotes";
import { sentTo } from "./sentMessages";
import { writeSession } from "./tauri";
import { boxIsEmpty, terminalText, type ReplyCli } from "./terminalText";

const RULE = /^\s*─{20,}/;
/** Hangul from a dropped file name is in parts, and whole on the screen. */
const plain = (text: string) => text.normalize("NFC").replace(/\s+/g, "");

/** What is in Claude Code's own message box, the last one between two lines, without its spaces. */
export function claudeBox(screen: string, sign = "❯"): string {
  const lines = screen.split("\n");
  const [start, end] = lines.flatMap((l, i) => (RULE.test(l) ? [i] : [])).slice(-2);
  const box = lines.slice(start + 1, end);
  return end !== undefined && (box[0] ?? "").trimStart().startsWith(sign) ? plain(box.join("\n").replace(sign, "")) : "";
}

/** What is in omp's box, which is at the very end. Of a long message only the last lines are shown. */
export function ompBox(screen: string): string {
  const parts = screen.split(/^╰─(?=\s|$)/m);
  return parts.length < 2 ? "" : plain(parts[parts.length - 1]);
}

/** Enough of the end of a message to know it by. */
const END = 20;
/** Whether omp put this message back. It may suggest how the last word goes on. */
export const ompHandedBack = (box: string, asked: string[]): string | undefined =>
  asked.find((text) => {
    const whole = plain(text);
    return whole !== "" && (box.startsWith(whole) || (box.length >= END && whole.endsWith(box)));
  });

/** Which message is in the box. Claude Code shows a long one only as "[Pasted text #1 +13 lines]". */
export function handedBack(box: string, asked: string[]): string | undefined {
  const folded = /^\[Pastedtext#\d+\+(\d+)lines\]$/.exec(box);
  return asked.find((text) =>
    folded ? text.trim().split("\n").length === Number(folded[1]) + 1 : box !== "" && plain(text) === box
  );
}

/** Antigravity puts back all that waited for its turn, one below the other. */
export function agyHandedBack(box: string, asked: string[]): string | undefined {
  for (let from = 0; box && from < asked.length; from++)
    for (let to = from + 1; to <= asked.length; to++) {
      const text = asked.slice(from, to).join("\n");
      if (plain(text) === box) return text;
    }
  return undefined;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ON_ITS_WAY_MS = 3000;
/** How long a CLI may still show a message in its box that it has taken and written down. */
const DRAWN_MS = 400;
/** The message of these that the CLI put back into its box, if any. */
function putBack(sessionId: string, cli: ReplyCli, asked: string[]): string | undefined {
  const screen = terminalText(sessionId);
  if (cli === "omp") return ompHandedBack(ompBox(screen), asked);
  if (cli === "agy") return agyHandedBack(claudeBox(screen, ">"), asked);
  return cli === "claude" ? handedBack(claudeBox(screen), asked) : undefined;
}

/** Empties the box. In Antigravity Ctrl+C leaves the text there, and a second one ends the program. */
async function emptyBox(sessionId: string, cli: ReplyCli): Promise<void> {
  if (cli !== "agy") return writeSession(sessionId, "\x03");
  // A line at a time, from the last one.
  for (let i = 0; i < 200 && !boxIsEmpty(sessionId, cli) && !readQuestion(terminalText(sessionId), cli); i++) {
    await writeSession(sessionId, "\x15\x7f");
    await wait(40);
  }
}

/**
 * Empties the box of a message that was stopped in the terminal: the next one would be added to it.
 * Returns it. What the user changed in it is theirs and is left alone.
 */
export async function clearPutBack(sessionId: string, cli: ReplyCli, asked: string[]): Promise<string | null> {
  if (boxIsEmpty(sessionId, cli)) return null;
  let back = putBack(sessionId, cli, asked);
  // One that the CLI has not written down yet may still be on its way into it, not back from it. It can
  // have waited long behind a question, so it counts how long the text stays in the box from now on.
  const began = Date.now();
  // Once it is written down it is no longer among those sent, but can be in the box a moment longer.
  let most = DRAWN_MS;
  while (back !== undefined && Date.now() - began < most) {
    if (sentTo(sessionId).some((m) => plain(m.text) === plain(back ?? ""))) most = ON_ITS_WAY_MS;
    await wait(100);
    back = putBack(sessionId, cli, asked);
  }
  if (back === undefined) return null;
  await emptyBox(sessionId, cli);
  for (let i = 0; i < 10 && putBack(sessionId, cli, asked) !== undefined; i++) await wait(100);
  return back;
}

const WAITS = /^\s*\S\s+Waiting for (\d+) background agents? to finish/;
/** How many subagents Claude Code waits for after its answer. The line stays further up when that is over. */
function awaited(screen: string): number {
  const lines = screen.split("\n");
  const box = lines.flatMap((l, i) => (RULE.test(l) ? [i] : [])).at(-2);
  // Below its last line there may be one more with a hint.
  const [first, last] = lines.slice(0, box).filter((l) => l.trim()).slice(-2);
  const line = [last, /^\s*(?:❯|\S\s+\S+… |\S\s+\S+ for )/.test(last ?? "") ? "" : first].find((l) => WAITS.test(l ?? ""));
  return Number(WAITS.exec(line ?? "")?.[1] ?? 0);
}
/** Whether Claude Code has answered and only waits for its subagents, which its Esc does not stop. */
export const waitsForHelpers = (screen: string): boolean => awaited(screen) > 0;
/** How many subagents go on although the agent itself has answered. Null when the CLI names no number, 0 for none. */
export function helpersLeft(screen: string, cli: ReplyCli): number | null {
  if (cli === "omp") return ompHelpers(screen).length;
  const lines = screen.split("\n");
  if (cli === "copilot") return lines.filter((l) => l.trim()).slice(-2).some((l) => /^\s*\S Waiting for background agents\b/.test(l)) ? null : 0;
  return cli === "claude" ? awaited(screen) : 0;
}
/** Says in the chat that they were stopped, once the terminal no longer shows them. */
async function noteWhenGone(sessionId: string, cli: ReplyCli, helpers: number | null): Promise<void> {
  if (helpers === 0) return;
  for (let i = 0; i < 25; i++) {
    if (helpersLeft(terminalText(sessionId), cli) === 0) return noteStoppedHelpers(sessionId, helpers);
    await wait(200);
  }
}
/** Whether it has answered and only a command it started goes on, which no key of the CLI stops. */
export function onlyCommandRuns(screen: string, cli: ReplyCli): boolean {
  const lines = screen.split("\n");
  if (cli === "copilot") return lines.filter((l) => l.trim()).slice(-2).some((l) => /^\s*\S Waiting for background shells\b/.test(l));
  if (cli === "agy") return /^\? for shortcuts\s.*\s\d+ (?:task\(s\)|subagents?)(?: |$)/.test(lines.filter((l) => l.trim()).at(-1) ?? "");
  if (cli !== "claude") return false;
  const box = lines.flatMap((l, i) => (RULE.test(l) ? [i] : [])).at(-2);
  // Below its last line there may be one more with a hint.
  const above = lines.slice(0, box).filter((l) => l.trim()).slice(-2);
  return box !== undefined && above.some((l) => /^\s*\S\s+\S+ for .* · \d+ shells? still running\s*$/.test(l));
}
/**
 * Whether Antigravity says right above its box that it was stopped. Its record says nothing of that when
 * it had not begun to answer.
 */
export function saysStopped(screen: string): boolean {
  const lines = screen.split("\n").filter((l) => l.trim());
  const below = lines.map((l) => /^─{20,}$/.test(l)).lastIndexOf(true);
  const above = lines.slice(0, Math.max(0, below)).map((l) => /^─{20,}$/.test(l)).lastIndexOf(true);
  return above > 0 && /^\s*⎿\s+Interrupted ·/.test(lines[above - 1]);
}

const ASKS_AGAIN = /ctrl\+x ctrl\+k again to stop/;

/**
 * Claude Code's own keys for stopping its subagents, whether or not it has any: without one it only says so.
 * It wants the keys twice, and asks for it.
 */
async function stopHelpers(sessionId: string): Promise<void> {
  for (let i = 0; i < 2; i++) {
    // They must not answer a question that has appeared meanwhile.
    if (readQuestion(terminalText(sessionId), "claude")) return;
    await writeSession(sessionId, "\x18\x0b");
    for (let n = 0; i === 0 && !ASKS_AGAIN.test(terminalText(sessionId)); n++) {
      if (n === 12) return;
      await wait(100);
    }
  }
}

/** The subagents of omp that work, as listed above its box. */
export function ompHelpers(screen: string): string[] {
  const lines = screen.split("\n");
  const from = lines.map((l) => /^\s*Subagents · \d+ running\b/.test(l)).lastIndexOf(true);
  if (from < 0) return [];
  const names: string[] = [];
  for (const line of lines.slice(from + 1)) {
    const name = /^\s*[├└]─ \S+ ([\w.-]+)(?:\s|$)/.exec(line)?.[1];
    if (!name) break;
    names.push(name);
  }
  return names;
}

/** Esc only makes omp stop waiting for its subagents. Its own command ends each of them. */
async function stopOmpHelpers(sessionId: string): Promise<number> {
  const asked = new Set<string>();
  // The list follows a moment after Esc, and may not have room for all of them.
  for (let quiet = 0; quiet < 6; ) {
    await wait(200);
    const screen = terminalText(sessionId);
    const next = ompHelpers(screen).find((name) => !asked.has(name));
    if (next === undefined || /^\s*⎋ /m.test(screen.split("\n").slice(-6).join("\n"))) {
      quiet++;
      continue;
    }
    // Text of the user would become part of the command.
    if (readQuestion(screen, "omp") || !boxIsEmpty(sessionId, "omp")) return 0;
    quiet = 0;
    asked.add(next);
    await writeSession(sessionId, `/jobs kill ${next}\r`);
  }
  return asked.size;
}

/**
 * Stops what the agent does, as its own key would. Returns what Claude Code, omp or Antigravity puts back into
 * its box when it had not begun to answer: left there, the next message would be added to it.
 */
export async function stopAgent(sessionId: string, cli: ReplyCli, asked: string[]): Promise<string | null> {
  // It says that it works a moment before the message leaves its box, and ignores the key until then.
  for (let i = 0; i < 20 && putBack(sessionId, cli, asked) !== undefined; i++) await wait(50);
  // Its key could answer a question that has just appeared.
  const screen = terminalText(sessionId);
  if (readQuestion(screen, cli)) return null;
  // It has answered, and only what it left in the background goes on. Esc twice would open its list to go back.
  if (cli === "agy" && onlyCommandRuns(screen, cli)) return null;
  if (cli === "claude" && waitsForHelpers(screen)) {
    await stopHelpers(sessionId);
    void noteWhenGone(sessionId, cli, helpersLeft(screen, cli));
    return null;
  }
  const empty = boxIsEmpty(sessionId, cli);
  // Copilot goes on after Esc.
  await writeSession(sessionId, cli === "copilot" ? "\x03" : "\x1b");
  // Text that was there before is the user's own.
  const mayReturn = cli === "claude" ? claudeBox(screen) === "" : (cli === "omp" || cli === "agy") && empty;
  for (let i = 0; mayReturn && i < 10; i++) {
    await wait(150);
    const back = putBack(sessionId, cli, asked);
    if (back === undefined) continue;
    // With text in the box this only empties it.
    await emptyBox(sessionId, cli);
    return back;
  }
  // Esc stops only the agent itself: subagents it has just started would go on. Copilot stops them too.
  if (cli === "claude") await stopHelpers(sessionId);
  if (cli === "omp") void noteWhenGone(sessionId, cli, await stopOmpHelpers(sessionId));
  if (cli === "copilot") void noteWhenGone(sessionId, cli, helpersLeft(screen, cli));
  return null;
}
