import { useEffect, useRef, useState } from "react";
import { currentUsage, readCopilotUsage, readUsage, type CliUsage } from "./usage";

const REFRESH_MS = 15_000;
/** Claude Code reports a moment after it has answered. */
const SETTLE_MS = 2_000;

/** What the CLIs last said about the limits of their subscriptions. */
export function useUsage(refresh: number, copilots: string[]): { shown: CliUsage[]; now: number } {
  const copilotsRef = useRef(copilots);
  copilotsRef.current = copilots;
  const [usage, setUsage] = useState<CliUsage[]>([]);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (document.hidden) return;
      void readUsage()
        .then((next) => {
          if (cancelled) return;
          const time = Date.now() / 1000;
          const copilot = readCopilotUsage(copilotsRef.current, time);
          setUsage(copilot ? [...next, copilot] : next);
          setNow(time);
        })
        .catch(() => {});
    };
    load();
    const settled = setTimeout(load, SETTLE_MS);
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearTimeout(settled);
      clearInterval(timer);
    };
  }, [refresh]);
  return { shown: currentUsage(usage, now), now };
}
