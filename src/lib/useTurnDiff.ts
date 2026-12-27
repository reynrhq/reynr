import { useEffect, useState } from "react";
import { getCheckpointChanges, listGitCheckpoints, type ChangedFile, type GitCheckpoint, type ReplyTurn } from "./tauri";
import type { ReplyCli } from "./terminalText";

export interface TurnDiff {
  record: GitCheckpoint;
  files: ChangedFile[];
  additions: number;
  deletions: number;
}

const lists = new Map<string, { at: number; list: Promise<GitCheckpoint[]> }>();

function recent(cwd: string): Promise<GitCheckpoint[]> {
  const cached = lists.get(cwd);
  if (cached && Date.now() - cached.at < 2000) return cached.list;
  const list = listGitCheckpoints(cwd).catch(() => []);
  lists.set(cwd, { at: Date.now(), list });
  return list;
}

/** How long work must go on after the next message to be part of it. */
const WENT_ON_MS = 1000;

/**
 * The record Reynr made of the same work. One that also has the changes of other tasks is found
 * only with the id of the session, for places that say so. Work that began after this turn ended, or
 * closer to the next one (`nextAt`), belongs to a later turn: instructions can be seconds apart.
 * One record can span several messages, when the next one was taken up while the agent worked. It
 * belongs to the last of them, so that the same changes are not shown twice.
 */
export function recordOf(list: GitCheckpoint[], cli: ReplyCli, turn: ReplyTurn, sessionId?: string, nextAt?: string | null): GitCheckpoint | null {
  const at = turn.at ? Date.parse(turn.at) : NaN;
  const ended = turn.ended ? Date.parse(turn.ended) : Infinity;
  const next = nextAt ? Date.parse(nextAt) : Infinity;
  const own = list.filter(
    ({ turn: t }) =>
      t?.kind === "turn" &&
      !(t.ended_ms <= at) &&
      // It went on with the next message, below which it is shown then.
      !(t.ended_ms > next + WENT_ON_MS) &&
      (sessionId && t.session ? t.session === sessionId : t.command?.includes(cli) && t.together.length === 0)
  );
  const near = own.filter(
    ({ turn: t }) => Math.abs(t!.started_ms - at) < 5000 && t!.started_ms <= ended + 300 && Math.abs(t!.started_ms - at) <= Math.abs(t!.started_ms - next)
  );
  const found = near.length > 0 ? near : own.filter(({ turn: t }) => t!.started_ms < at && t!.ended_ms > at + WENT_ON_MS);
  return found.length === 1 ? found[0] : null;
}

/** Shown at once when the chat is opened again, which keeps its place, and then read again. */
const known = new Map<string, TurnDiff>();
const MAX_KNOWN = 500;

/** Lines changed by a finished turn, from the history Reynr keeps in git. */
export function useTurnDiff(
  cwd: string,
  cli: ReplyCli,
  turn: ReplyTurn,
  finished: boolean,
  sessionId?: string,
  nextAt?: string | null
): TurnDiff | null {
  const { at, ended } = turn;
  const key = JSON.stringify([cwd, cli, at, ended, sessionId, nextAt]);
  const [diff, setDiff] = useState<TurnDiff | null>(() => (finished && known.get(key)) || null);
  useEffect(() => {
    setDiff((finished && known.get(key)) || null);
    if (!finished || !at) return;
    let stale = false;
    const load = async () => {
      const record = recordOf(await recent(cwd), cli, { at, ended } as ReplyTurn, sessionId, nextAt);
      if (!record || stale) return;
      const files = await getCheckpointChanges(cwd, record.ref_name, false).catch(() => []);
      if (stale || files.length === 0) return;
      const next = {
        record,
        files,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
      };
      if (known.size >= MAX_KNOWN) known.clear();
      known.set(key, next);
      setDiff(next);
    };
    void load();
    // The record is saved a moment after the agent reports that it is done.
    const again = setTimeout(() => void load(), 2500);
    return () => {
      stale = true;
      clearTimeout(again);
    };
  }, [cwd, cli, at, ended, finished, sessionId, nextAt, key]);
  return diff;
}
