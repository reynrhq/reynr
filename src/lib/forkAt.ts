import { boxHolds, emptyBox, plainText, until, wait } from "./cliBox";
import { cliConversationId } from "./conversationId";
import { canTakeFirst, startScreen } from "./startScreen";
import { writeSession } from "./tauri";
import { screenLines, terminalText, type ReplyCli } from "./terminalText";

/**
 * Arguments that open a copy of a conversation, while the first one stays as it is. Copilot and Antigravity have none: they
 * can only fork the conversation that is open, and then show the copy in place of the first one.
 */
export function forkArgs(cli: ReplyCli, conversation: string): string[] | null {
  const id = cliConversationId(conversation);
  if (!id) return null;
  return { claude: ["--resume", id, "--fork-session"], codex: ["fork", id], omp: ["--fork", id], copilot: null, agy: null }[cli];
}

const LEFT = "\x1b[D";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
/** Enough of a message to know it by in a list, which shows one line of it. */
const START = 24;
const begins = (line: string, text: string) => {
  const shown = plainText(line).replace(/(?:…|\.\.\.)$/, "");
  const whole = plainText(text);
  return shown !== "" && (shown.length >= START ? whole.startsWith(shown.slice(0, START)) : whole.startsWith(shown));
};

/** The chosen message in Claude Code's list. */
export const claudeAt = (screen: string): string | null => {
  const list = screen.slice(screen.lastIndexOf("Restore the code and/or conversation"));
  return list.length === screen.length ? null : (/^ *❯ (.+)$/m.exec(list)?.[1] ?? null);
};
/** The chosen message in omp's list, which stands in a frame of its own. */
export const ompAt = (screen: string): string | null => {
  const list = screen.slice(screen.lastIndexOf("↶ Rewind"));
  return screen.includes("↶ Rewind") ? (list.split("\n").map((l) => /^┆\s+(\S.*?)\s*┆$/.exec(l)?.[1]).find(Boolean) ?? null) : null;
};

/**
 * Goes back in the copy to just before a message and takes its text out of the box, for the chat. `back`
 * counts the messages after it. Files are never changed. False when the CLI did not follow: then the
 * user goes on in the terminal.
 */
export async function goBackTo(sessionId: string, cli: ReplyCli, text: string, back: number): Promise<boolean> {
  const screen = () => terminalText(sessionId);
  const press = (keys: string) => writeSession(sessionId, keys);
  let since: number | null = null;
  const ready = () => {
    const lines = screenLines(sessionId);
    since = startScreen(lines, cli) === "ready" ? (since ?? Date.now()) : null;
    return canTakeFirst(lines, cli, since === null ? 0 : Date.now() - since);
  };
  if (!(await until(ready, 40_000))) return false;
  await wait(600);
  if (!ready()) return false;
  if (cli === "claude") {
    await press("/rewind");
    await wait(500);
    await press("\r");
    if (!(await until(() => claudeAt(screen()) !== null, 5000))) return false;
    // The last entry is where the conversation is now.
    for (let i = 0; i <= back; i++) {
      await press(UP);
      await wait(120);
    }
    if (!begins(claudeAt(screen()) ?? "", text)) return false;
    await press("\r");
    const option = () => /^ *❯ \d+\. (.+)$/m.exec(screen())?.[1].trim();
    if (!(await until(() => option() !== undefined, 4000))) return false;
    for (let i = 0; i < 6 && option() !== "Restore conversation"; i++) {
      await press(DOWN);
      await wait(120);
    }
    if (option() !== "Restore conversation") return false;
    await press("\r");
  } else if (cli === "codex") {
    const browsing = () => /^\s*Browsing · .*rewind/m.test(screen());
    await press("\x1b");
    await wait(300);
    if (!browsing()) await press("\x1b");
    if (!(await until(browsing, 3000))) return false;
    for (let i = 0; i < back; i++) {
      await press(LEFT);
      await wait(150);
    }
    if (!browsing()) return false;
    await press("\r");
  } else if (cli === "omp") {
    await press("/branch");
    await wait(500);
    await press("\r");
    if (!(await until(() => ompAt(screen()) !== null, 5000))) return false;
    // It begins at the last answer, and the first step goes to the message before it.
    for (let i = 0; i <= back; i++) {
      await press(LEFT);
      await wait(150);
    }
    if (!begins(ompAt(screen()) ?? "", text)) return false;
    await press("\r");
  } else return false;
  // The CLI puts the message into its box, which shows that it went to the right place.
  return (await until(() => boxHolds(screen(), cli, text), 6000)) && emptyBox(sessionId, cli, text);
}
