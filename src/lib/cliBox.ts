import { claudeBox, handedBack, ompBox, ompHandedBack } from "./stopAgent";
import { writeSession } from "./tauri";
import { boxIsEmpty, type ReplyCli } from "./terminalText";

export const plainText = (text: string) => text.normalize("NFC").replace(/\s+/g, "");
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(check: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; !check(); await wait(60)) if (Date.now() > end) return false;
  return true;
}

/** What is in Copilot's box, without its spaces. It stands between two bars, and on Windows two lines. */
export function copilotBox(screen: string): string {
  const lines = screen.split("\n");
  const end = lines.map((l) => /^\s*(?:╹▀{5}|─{10})/.test(l)).lastIndexOf(true);
  const start = lines.slice(0, Math.max(end, 0)).map((l) => /^\s*(?:╻▄{5}|─{10})/.test(l)).lastIndexOf(true);
  return start < 0 ? "" : plainText(lines.slice(start + 1, end).map((l) => l.replace(/^\s*[┃❯]/, "")).join("\n"));
}

/** What is in Codex's box: from its last prompt to the empty line below it. */
export function codexBox(screen: string): string {
  const lines = screen.split("\n");
  const start = lines.map((l) => /^› ?/.test(l)).lastIndexOf(true);
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => !/^ {2}\S/.test(l) || / · /.test(l));
  return plainText([lines[start].slice(1), ...rest.slice(0, end < 0 ? rest.length : end)].join("\n"));
}

/** Whether the box holds exactly this text, as far as the CLI shows it. */
export function boxHolds(screen: string, cli: ReplyCli, text: string): boolean {
  if (cli === "claude") return handedBack(claudeBox(screen), [text]) !== undefined;
  if (cli === "agy") return plainText(text) !== "" && claudeBox(screen, ">") === plainText(text);
  if (cli === "omp") return ompHandedBack(ompBox(screen), [text]) !== undefined;
  return plainText(text) !== "" && (cli === "copilot" ? copilotBox(screen) : codexBox(screen)) === plainText(text);
}

/** Deletes what the box is known to hold, key by key: other keys would stop an agent that works. */
export async function emptyBox(sessionId: string, cli: ReplyCli, text: string): Promise<boolean> {
  await writeSession(sessionId, "\x7f".repeat([...text.normalize("NFC")].length + 4));
  return until(() => boxIsEmpty(sessionId, cli), 2000);
}
