import type { SplitSide } from "./split";

/** Tasks shown together, of any project. Null is a pane that still asks which one to show. */
export interface Panes {
  /** Names this split. Another one of the same tasks is a new one. */
  key: number;
  ids: (string | null)[];
  /** How two stand. More of them are in two rows. */
  side: SplitSide;
}

let keys = 0;
const made = (ids: Panes["ids"], side: SplitSide): Panes => ({ key: ++keys, ids, side });
const isReal = (id: string | null): id is string => id !== null;

export const panesOf = (all: Panes[], id: string | null): Panes | null => (id === null ? null : (all.find((p) => p.ids.includes(id)) ?? null));
const swapIn = (all: Panes[], was: Panes, now: Panes | null): Panes[] => all.flatMap((p) => (p === was ? (now ? [now] : []) : [p]));
/** One pane alone is no split, and neither are only empty ones. */
const kept = (p: Panes): Panes | null => (p.ids.length > 1 && p.ids.some(isReal) ? p : null);

const LEAST_WIDTH = 380;
const LEAST_HEIGHT = 300;
/** How many there is room for. Up to four always, as in a small window two in a row can still be read. */
export function mostPanes(width: number, height: number): number {
  if (height < 2 * LEAST_HEIGHT) return 4;
  return Math.min(8, Math.max(4, 2 * Math.floor(width / LEAST_WIDTH)));
}

export function without(all: Panes[], id: string): Panes[] {
  const from = panesOf(all, id);
  return from ? swapIn(all, from, kept({ ...from, ids: from.ids.filter((i) => i !== id) })) : all;
}
/** Takes away the pane at `at`, which may be an empty one. */
export const withoutPane = (all: Panes[], panes: Panes, at: number): Panes[] => swapIn(all, panes, kept({ ...panes, ids: panes.ids.filter((_, i) => i !== at) }));
export const unsplit = (all: Panes[], front: string): Panes[] => all.filter((p) => !p.ids.includes(front));

/** Two next to each other or above each other. */
export function splitTo(all: Panes[], front: string, side: SplitSide): Panes[] {
  const now = panesOf(all, front);
  return now ? swapIn(all, now, made(now.ids, side)) : [...all, made([front, null], side)];
}
/** Empty panes up to `count`. */
export function splitInto(all: Panes[], front: string, count: number): Panes[] {
  const now = panesOf(all, front) ?? made([front], "right");
  if (now.ids.length >= count) return all;
  const next = { ...now, ids: [...now.ids, ...Array<null>(count - now.ids.length).fill(null)] };
  return all.includes(now) ? swapIn(all, now, next) : [...all, next];
}

/** Shows `id` with `front`: in an empty pane, in one more, or where all are taken in place of the last other one. */
export function beside(all: Panes[], front: string, id: string, side: SplitSide, most: number): Panes[] {
  if (front === id) return all;
  const now = panesOf(all, front);
  if (now?.ids.includes(id)) return now.ids.length === 2 && now.side !== side ? swapIn(all, now, made(now.ids, side)) : all;
  const others = without(all, id);
  if (!now) return [...others, made([front, id], side)];
  const ids = [...now.ids];
  const empty = ids.indexOf(null);
  if (empty >= 0) ids[empty] = id;
  else if (ids.length < most) ids.push(id);
  else ids[ids[ids.length - 1] === front ? ids.length - 2 : ids.length - 1] = id;
  return swapIn(others, now, { ...now, ids });
}

/** Another task in one pane. One that is already shown changes places with it. */
export function putIn(all: Panes[], panes: Panes, at: number, id: string): Panes[] {
  const was = panes.ids[at];
  const there = panes.ids.indexOf(id);
  const ids = panes.ids.map((i, n) => (n === at ? id : n === there ? was : i));
  return swapIn(there < 0 ? without(all, id) : all, panes, { ...panes, ids });
}
/** Changes places with the next one. */
export function swapNext(all: Panes[], id: string): Panes[] {
  const now = panesOf(all, id);
  if (!now) return all;
  const at = now.ids.indexOf(id);
  const next = (at + 1) % now.ids.length;
  return swapIn(all, now, { ...now, ids: now.ids.map((i, n) => (n === at ? now.ids[next] : n === next ? id : i)) });
}

/**
 * Another task came to the front, such as by a press in the list. An empty pane was waiting for one.
 * Else one of the same project takes the place of the one before, and one of another project is shown
 * alone: a press on any task of the split brings all of them back.
 */
export function brought(all: Panes[], from: string | null, to: string | null, sameProject: boolean, wanted: number | null = null): Panes[] {
  const now = panesOf(all, from);
  if (!now || to === null || from === to || panesOf(all, to)) return all;
  const empty = wanted !== null && now.ids[wanted] === null ? wanted : now.ids.indexOf(null);
  if (empty >= 0) return putIn(all, now, empty, to);
  return sameProject ? putIn(all, now, now.ids.indexOf(from), to) : all;
}

/** Without the tasks that are gone. */
export function pruned(all: Panes[], there: (id: string) => boolean): Panes[] {
  if (all.every((p) => p.ids.every((i) => i === null || there(i)))) return all;
  return all.flatMap((p) => kept({ ...p, ids: p.ids.filter((i) => i === null || there(i)) }) ?? []);
}
/** The one to go on with when `id` is closed: the next, or the one before the last. */
export function neighbour(panes: Panes | null, id: string): string | null {
  const ids = panes?.ids.filter(isReal) ?? [];
  const at = ids.indexOf(id);
  return at < 0 ? null : (ids[at + 1] ?? ids[at - 1] ?? null);
}

/** Three and more stand in two rows, of which the first has one more where the number is odd. */
export function gridOf(count: number): { columns: number; at: (i: number) => { row: 1 | 2; column: number; span: number } } {
  const first = Math.ceil(count / 2);
  const second = count - first;
  const columns = first === second ? first : first * second;
  return {
    columns,
    at: (i) => {
      const row = i < first ? 1 : 2;
      const span = columns / (row === 1 ? first : second);
      return { row, column: (row === 1 ? i : i - first) * span + 1, span };
    },
  };
}
