import { useEffect, useRef } from "react";
import { readQuestion } from "./cliQuestion";
import { watchTyped } from "./commandNotes";
import type { AgentStatus } from "./tauri";
import { boxIsEmpty, boxText, listIsOpen, screenLines, terminalText, type ReplyCli } from "./terminalText";

/** Whose terminal is in front, and what to do when Enter is pressed there. */
const onEnter = new Map<string, () => void>();
export const enterPressed = (sessionId: string): void => onEnter.get(sessionId)?.();

const LOOK_MS = 250;
/** One page can follow another, such as how much to think after the model. */
const CLOSED_FOR = 4;

/**
 * While the terminal of an agent is shown: goes back to the chat once a list or page that was open there
 * is closed, unless the user has begun to write there. After a question only when the user came from the chat to answer it (`fromChat`): who works
 * in the terminal would be taken away from it by every permission.
 */
export function BackToChat({ sessionId, cli, status, fromChat, onBack }: { sessionId: string; cli: ReplyCli; status: AgentStatus; fromChat: boolean; onBack: () => void }) {
  const now = useRef({ status, fromChat, onBack });
  now.current = { status, fromChat, onBack };
  useEffect(() => {
    const watch = () => void watchTyped(sessionId, cli, () => now.current.status === "working");
    onEnter.set(sessionId, watch);
    return () => {
      if (onEnter.get(sessionId) === watch) onEnter.delete(sessionId);
    };
  }, [sessionId, cli]);
  useEffect(() => {
    let open = 0;
    let closed = 0;
    const timer = setInterval(() => {
      const screen = terminalText(sessionId);
      const asks = now.current.status === "blocked" || readQuestion(screen, cli) !== null;
      if (listIsOpen(screen) || (asks && now.current.fromChat)) {
        open++;
        closed = 0;
      } else if (open < 2 || asks) {
        open = asks ? open : 0;
        closed = 0;
      } else if (boxText(screenLines(sessionId), cli) && !boxIsEmpty(sessionId, cli)) {
        // Who goes on writing here stays here.
        open = 0;
        closed = 0;
      } else if (boxText(screenLines(sessionId), cli) && ++closed >= CLOSED_FOR) {
        open = 0;
        now.current.onBack();
      }
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [sessionId, cli]);
  return null;
}
