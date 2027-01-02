import { useCallback, useEffect, useRef, useState } from "react";
import { readList, START_QUESTION, type CliList } from "./cliList";
import type { AgentStatus } from "./tauri";
import { onDrawn, terminalText, type ReplyCli } from "./terminalText";

const LOOK_MS = 250;
/** A screen that was not written to for this long is drawn whole. */
const STILL_MS = 40;

export const isStartQuestion = (list: CliList | null): boolean => list !== null && list.items.length > 0 && START_QUESTION.test(list.title);

/** How long a list may take to go after its last key. */
const LEAVES_MS = 1000;

/**
 * `left`: the last key of the list was pressed, so it is not shown any more, also while the terminal
 * still shows it. Another one that follows is.
 *
 * The list that is open in the terminal now. A question for permission is never read as one. */
export function useCliList(sessionId: string, cli: ReplyCli, status: AgentStatus): { list: CliList | null; read: () => CliList | null; left: () => void } {
  const blocked = status === "blocked";
  const read = useCallback(() => {
    const now = readList(terminalText(sessionId), cli);
    // These two draw a list whole, with a line of its own at the top. In the others a question for
    // permission whose start is out of view could look like a list.
    return blocked && cli !== "claude" && cli !== "omp" && !isStartQuestion(now) ? null : now;
  }, [sessionId, cli, blocked]);
  const [list, setList] = useState<CliList | null>(null);
  const leaving = useRef(0);
  const left = useCallback(() => {
    leaving.current = read() ? Date.now() + LEAVES_MS : 0;
    setList(null);
  }, [read]);
  useEffect(() => {
    let before = "";
    const show = (now: CliList | null) => {
      if (!now || Date.now() > leaving.current) leaving.current = 0;
      else return;
      setList((shown) => (JSON.stringify(shown) === JSON.stringify(now) ? shown : now));
    };
    let still: ReturnType<typeof setTimeout> | undefined;
    const stop = onDrawn(sessionId, () => {
      clearTimeout(still);
      // One list can follow another with nothing between them, so that it is gone is left to the slow look.
      still = setTimeout(() => {
        const now = read();
        if (now || leaving.current > 0) show(now);
      }, STILL_MS);
    });
    const look = () => {
      const now = read();
      const seen = JSON.stringify(now);
      // Seen twice: a screen can be read half drawn.
      if (seen === before) show(now);
      before = seen;
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => {
      stop();
      clearTimeout(still);
      clearInterval(timer);
    };
  }, [read, sessionId]);
  return { list, read, left };
}
