import { useCallback, useEffect, useState } from "react";
import { readList, START_QUESTION, type CliList } from "./cliList";
import type { AgentStatus } from "./tauri";
import { terminalText, type ReplyCli } from "./terminalText";

const LOOK_MS = 250;

export const isStartQuestion = (list: CliList | null): boolean => list !== null && list.items.length > 0 && START_QUESTION.test(list.title);

/** What can be chosen or read in the chat. Any other page is left to the terminal. */
export const isShown = (list: CliList | null): list is CliList => list !== null && list.kind !== "other";

/** The list that is open in the terminal now. A question for permission is never read as one. */
export function useCliList(sessionId: string, cli: ReplyCli, status: AgentStatus): { list: CliList | null; read: () => CliList | null } {
  const blocked = status === "blocked";
  const read = useCallback(() => {
    const now = readList(terminalText(sessionId), cli);
    // These two draw a list whole, with a line of its own at the top. In the others a question for
    // permission whose start is out of view could look like a list.
    return blocked && cli !== "claude" && cli !== "omp" && !isStartQuestion(now) ? null : now;
  }, [sessionId, cli, blocked]);
  const [list, setList] = useState<CliList | null>(null);
  useEffect(() => {
    let before = "";
    const look = () => {
      const now = read();
      const seen = JSON.stringify(now);
      // Seen twice: a screen can be read half drawn.
      if (seen === before) setList((shown) => (JSON.stringify(shown) === seen ? shown : now));
      before = seen;
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [read]);
  return { list, read };
}
