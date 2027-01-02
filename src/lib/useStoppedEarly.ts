import { useEffect, useState } from "react";
import { saysStopped } from "./stopAgent";
import { terminalText, type ReplyCli } from "./terminalText";

/** Whether the last message of Antigravity was stopped before it began to answer. Only the terminal says so. */
export function useStoppedEarly(sessionId: string, cli: ReplyCli, resting: boolean): boolean {
  const [stopped, setStopped] = useState(false);
  const looks = cli === "agy" && resting;
  useEffect(() => {
    setStopped(false);
    if (!looks) return;
    // The screen can follow the status a moment later.
    let left = 10;
    const look = () => {
      const now = saysStopped(terminalText(sessionId));
      setStopped(now);
      if (now || --left <= 0) clearInterval(timer);
    };
    const timer = setInterval(look, 200);
    look();
    return () => clearInterval(timer);
  }, [sessionId, looks]);
  return stopped;
}
