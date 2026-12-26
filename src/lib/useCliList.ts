import { useCallback, useEffect, useState } from "react";
import { readList, START_QUESTION, type CliList } from "./cliList";
import type { AgentStatus } from "./tauri";
import { terminalText, type ReplyCli } from "./terminalText";

const LOOK_MS = 250;

export const isStartQuestion = (list: CliList | null): boolean => list !== null && list.items.length > 0 && START_QUESTION.test(list.title);

/** What can be chosen or read with buttons. Any other page is drawn as it is. */
export const isShown = (list: CliList | null): list is CliList => list !== null && list.kind !== "other";

/** Signing in is left to the terminal: the app stays out of it. */
const SIGN_IN = /\b(?:log|sign)(?:ging|ning)? ?in\b|\bpaste (?:the )?code\b|\b(?:enter|paste) (?:your )?api key\b|\bpassword\b/i;
/** A page that is drawn in the chat as it is, with its keys. */
export const isPage = (list: CliList | null, command: string | null): boolean =>
  list?.kind === "other" && !/^\/(?:login|logout|auth)\b/.test(command ?? "") && !SIGN_IN.test(`${list.title}\n${list.about}`);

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
      if (seen === before) {
        setList((shown) => {
          // A page that is drawn as it is stays so until it is closed. Claude Code names other keys once
          // the mark is in its list, which then looks like one without tabs.
          const next = now && shown?.kind === "other" ? { ...now, kind: "other" as const } : now;
          return JSON.stringify(shown) === JSON.stringify(next) ? shown : next;
        });
      }
      before = seen;
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [read]);
  return { list, read };
}
