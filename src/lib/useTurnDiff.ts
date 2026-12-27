import { useEffect, useState } from "react";
import { getCheckpointChanges, listGitCheckpoints, type ChangedFile, type GitCheckpoint, type ReplyTurn, type TurnInfo } from "./tauri";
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

/** How long work must go on after a message to be part of it. */
const WENT_ON_MS = 1000;

/** A message near the one asked about: when it came, and whether the agent used a tool for it. */
export type NearTurn = Pick<ReplyTurn, "at" | "ended" | "tools"> & { from?: number };

/**
 * Below which message the recorded work is shown. A record starts close to its message; instructions
 * can be seconds apart. It can span several, when the next one was taken up while the agent worked.
 * Then it belongs to the last of them that used a tool, so that the same changes are not shown twice.
 */
function placeOf(work: TurnInfo, turns: NearTurn[]): NearTurn | undefined {
  const all = turns.filter((t) => t.at).map((t) => ({ t, at: Date.parse(t.at!), ended: t.ended ? Date.parse(t.ended) : Infinity }));
  const off = (x: { at: number }) => Math.abs(work.started_ms - x.at);
  const first = all.filter((x) => off(x) < 5000 && work.started_ms <= x.ended + 300).reduce<(typeof all)[0] | null>((a, x) => (a && off(a) <= off(x) ? a : x), null);
  const during = all.filter((x) => x !== first && x.at >= (first?.at ?? work.started_ms) && x.at < work.ended_ms - WENT_ON_MS);
  const some = first ? [first, ...during] : during;
  return (some.filter((x) => x.t.tools > 0).pop() ?? some[some.length - 1])?.t;
}

/** Messages that waited together are taken up at the same moment. */
const isSame = (a: NearTurn | undefined, b: NearTurn) => a?.at === b.at && (a?.from === undefined || b.from === undefined || a.from === b.from);

/**
 * The record Reynr made of the same work. One that also has the changes of other tasks is found
 * only with the id of the session, for places that say so. `turns` are the messages around this one.
 */
export function recordOf(list: GitCheckpoint[], cli: ReplyCli, turn: NearTurn, sessionId?: string, turns: NearTurn[] = [turn]): GitCheckpoint | null {
  const found = list.filter(
    ({ turn: t }) =>
      t?.kind === "turn" &&
      (sessionId && t.session ? t.session === sessionId : t.command?.includes(cli) && t.together.length === 0) &&
      isSame(placeOf(t, turns), turn)
  );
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
  turns: NearTurn[] = [turn]
): TurnDiff | null {
  const { at, ended, from } = turn;
  const key = JSON.stringify([cwd, cli, at, ended, sessionId, from]);
  const around = JSON.stringify(turns.map((t) => ({ at: t.at, ended: t.ended, tools: t.tools, from: t.from })));
  const [diff, setDiff] = useState<TurnDiff | null>(() => (finished && known.get(key)) || null);
  useEffect(() => {
    setDiff((finished && known.get(key)) || null);
    if (!finished || !at) return;
    let stale = false;
    const load = async () => {
      const list = await recent(cwd);
      if (stale) return;
      const near: NearTurn[] = JSON.parse(around);
      const record = recordOf(list, cli, near.find((t) => t.at === at && t.from === from) ?? { at, ended, tools: 0, from }, sessionId, near);
      if (!record) {
        // It went on with a later message, or nothing could be read.
        if (list.length > 0 && known.delete(key)) setDiff(null);
        return;
      }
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
  }, [cwd, cli, at, ended, finished, sessionId, around, key]);
  return diff;
}
