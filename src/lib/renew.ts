import { cliConversationId } from "./conversationId";
import { resumeArgs, type TerminalSession } from "./sessions";
import { movedConversation } from "./knownConversations";
import { readReplies, type Replies } from "./tauri";
import { replyCli, conversationText } from "./terminalText";

/** Arguments that open exactly this conversation again, or null when its name is not usable. */
export function conversationArgs(command: string | undefined, conversation: string): string[] | null {
  const id = cliConversationId(conversation);
  if (!id) return null;
  switch (command) {
    case "claude":
    case "omp":
      return ["--resume", id];
    case "codex":
      return ["resume", id];
    case "copilot":
      return [`--resume=${id}`];
    case "agy":
      return ["--conversation", id];
    default:
      return null;
  }
}

/**
 * Arguments that continue a conversation in another folder. Claude Code and omp look for one in the
 * folder they run in, so they get a copy there. Codex and Copilot go on with the same one.
 */
export function movedArgs(command: string | undefined, conversation: string | undefined, folder: string): string[] {
  const id = conversation && cliConversationId(conversation);
  if (!id) return [];
  switch (command) {
    case "claude":
      return ["--resume", id, "--fork-session"];
    case "omp":
      return ["--fork", id];
    case "codex":
      return ["resume", "-C", folder, id];
    case "copilot":
      return ["-C", folder, `--resume=${id}`];
    case "agy":
      return ["--conversation", id];
    default:
      return [];
  }
}

/** Claude Code tells which conversation it is in. One without a question has no turns and no file. */
export const isEmpty = (r: Replies): boolean => r.turns.length === 0 && !r.more;

/** The conversation an agent shows now, `"none"` when nothing was asked yet, or null when it can't be told. */
export async function shownConversation(s: TerminalSession): Promise<string | null> {
  const cli = replyCli(s.command);
  const replies = cli && (await readReplies(s.id, cli, s.cwd, conversationText(s.id), movedConversation(s.id), false).catch(() => null));
  return replies ? (isEmpty(replies) ? "none" : replies.id) : null;
}

/** The same for several. One that can't be told for sure is left out. */
export async function shownConversations(sessions: TerminalSession[]): Promise<Map<string, string>> {
  const found = await Promise.all(
    sessions.map(async (s) => {
      const id = await shownConversation(s);
      return [s.id, id === "none" ? null : id] as const;
    })
  );
  const ids = found.map(([, id]) => id);
  return new Map(
    found.filter((f): f is readonly [string, string] => f[1] !== null && ids.filter((id) => id === f[1]).length === 1)
  );
}

/**
 * The same session, started again. Its id stays, and with it its history and unsent question.
 * Without a known conversation the CLI shows its own list instead of opening a wrong one.
 */
export function startedAgain(s: TerminalSession, conversation: string | undefined): TerminalSession {
  return {
    ...s,
    run: (s.run ?? 0) + 1,
    args: (conversation && conversationArgs(s.command, conversation)) || resumeArgs(s.command, true),
    initialInput: undefined,
    reattached: false,
    detectedUrl: undefined,
    status: "idle",
    statusMessage: s.worktreeBranch ?? null,
    statusKnown: false,
    blockedSince: undefined,
    unseenSince: undefined,
  };
}
