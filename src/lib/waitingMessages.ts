import { boxHolds, emptyBox, plainText, until, wait } from "./cliBox";
import { readQuestion } from "./cliQuestion";
import { copilotWaiting, messageWaits } from "./sendNow";
import { writeSession } from "./tauri";
import { boxIsEmpty, terminalText, type ReplyCli } from "./terminalText";

/**
 * The key with which a CLI gives back messages that wait. Codex keeps one that was sent with Enter, and
 * only stopping the work would bring it back.
 */
const BACK: Record<ReplyCli, { key: string; oneByOne: boolean } | null> = {
  claude: { key: "\x1b[A", oneByOne: false },
  copilot: { key: "\x1b[A", oneByOne: false },
  omp: { key: "\x1b[1;3A", oneByOne: true },
  codex: null,
  agy: { key: "\x1b[A", oneByOne: false },
};
export const canTakeBack = (cli: ReplyCli): boolean => BACK[cli] !== null;

const LINES = 40;
/** Whether every one of these messages is shown as waiting. omp cuts them short, but counts them. */
export function allWait(screen: string, cli: ReplyCli, texts: string[]): boolean {
  if (!messageWaits(screen, cli)) return false;
  const end = screen.split("\n").slice(-LINES).join("\n");
  if (cli === "omp") return Number([...end.matchAll(/^\s*Steering · (\d+)\s*$/gm)].at(-1)?.[1] ?? 0) >= texts.length;
  if (cli === "copilot") return copilotWaiting(screen) === plainText(texts.join(""));
  const shown = plainText(end);
  return texts.every((text) => shown.includes(plainText(text).slice(0, 20)));
}

/** `gone`: it was taken up already. `left`: the text is in the box of the terminal, for the user to look at. */
export type TakenBack = "taken" | "gone" | "left" | "busy";

/** Takes every message that waits out of the CLI again. `texts` are those of the chat, in order. */
export async function takeWaiting(sessionId: string, cli: ReplyCli, texts: string[]): Promise<TakenBack> {
  const back = BACK[cli];
  const screen = () => terminalText(sessionId);
  if (!back || texts.length === 0) return "gone";
  // Each is typed a moment after it was sent. Before all of them wait, these keys would get in between
  // and mix two messages into one.
  const settled = () => allWait(screen(), cli, texts) && boxIsEmpty(sessionId, cli);
  for (const end = Date.now() + 5000; ; await wait(100)) {
    if (settled()) {
      await wait(400);
      if (settled()) break;
    }
    if (Date.now() > end) return messageWaits(screen(), cli) ? "busy" : "gone";
  }
  // The key would move in a question, or change what the user is writing in the terminal.
  if (readQuestion(screen(), cli)) return "busy";
  for (const text of back.oneByOne ? [...texts].reverse() : [texts.join("\n")]) {
    if (!messageWaits(screen(), cli)) return "gone";
    await writeSession(sessionId, back.key);
    if (!(await until(() => boxHolds(screen(), cli, text), 1500))) return boxIsEmpty(sessionId, cli) ? "gone" : "left";
    if (!(await emptyBox(sessionId, cli, text))) return "left";
  }
  return "taken";
}
