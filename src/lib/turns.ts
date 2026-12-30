import type { Answered, Replies, ReplyTurn, Step } from "./tauri";

const MAX_STEPS = 80;

/** What the agent works on, or did last. A question beside the conversation may stand below it. */
export const latestTurn = (turns: ReplyTurn[]): ReplyTurn | undefined => turns.filter((t) => !t.aside).at(-1);
/** The turn that followed in the conversation itself. */
export const nextTurn = (turns: ReplyTurn[], turn: ReplyTurn): ReplyTurn | undefined =>
  turns.slice(turns.indexOf(turn) + 1).find((t) => !t.aside);
/** The same question beside the conversation can come with two parts of it. */
const withoutAsidesOf = (turns: ReplyTurn[], others: ReplyTurn[]): ReplyTurn[] => {
  const there = new Set(others.filter((t) => t.aside).map((t) => `${t.at} ${t.prompt}`));
  return turns.filter((t) => !t.aside || !there.has(`${t.at} ${t.prompt}`));
};

/** The answers of a turn, oldest first, and last what it works on now. */
export const partsOf = (turn: ReplyTurn): Answered[] => [...(turn.earlier ?? []), { ...turn, at: turn.since ?? turn.at }];
/** All it did in the turn, with the first line of what it said on the way. */
export const stepsOf = (turn: ReplyTurn): Step[] => [
  ...(turn.earlier ?? []).flatMap((a) => [...a.steps, { kind: "say" as const, label: a.reply.split("\n")[0], detail: null, at: a.ended, ended: a.ended, failed: false }]),
  ...turn.steps,
];
/** The last answer that is there, also while it works on. */
export const answerOf = (turn: ReplyTurn): string => turn.reply || (turn.earlier?.[turn.earlier.length - 1]?.reply ?? "");
/** Answers that were read before and are no longer in the part that is read. */
function answersOf(start: ReplyTurn, first: ReplyTurn): Answered[] {
  const known = first.earlier ?? [];
  const from = known[0]?.ended ?? null;
  return [...(start.earlier ?? []).filter((a) => from === null || (a.ended !== null && a.ended < from)), ...known];
}

/**
 * Only the end of a conversation is read each time. What was read before stays in front of it, as
 * long as nothing between the two was missed.
 */
export function withKnownTurns(known: Replies | null | undefined, next: Replies | null): Replies | null {
  const first = next?.turns[0];
  if (!known || !next || !first || known.id !== next.id || next.end < known.end || first.from > known.end) return next;
  const before = withoutAsidesOf(known.turns, next.turns).filter((t) => t.from < first.from).map((t) => (t.helpers.length ? { ...t, helpers: [] } : t));
  if (before.length === 0) return next;
  let turns = next.turns;
  if (!first.prompt) {
    // The turn began before the part that was read.
    const start = latestTurn(before);
    if (!start) return next;
    const asides = before.splice(before.indexOf(start)).slice(1);
    const { prompt, at, from } = start;
    const earlier = answersOf(start, first);
    const same = earlier.length === (start.earlier?.length ?? 0);
    turns = [{ ...first, prompt, at, from, earlier, since: first.since ?? start.since, tools: same ? Math.max(start.tools, first.tools) : first.tools }, ...asides, ...turns.slice(1)];
  }
  return { ...next, turns: [...before, ...turns], more: known.more };
}

/** The second half of a turn after its first. What was cut in two is its first part. */
function joinParts(start: ReplyTurn, end: ReplyTurn): Partial<ReplyTurn> {
  const [cut, ...rest] = [...(end.earlier ?? []), end];
  if (start.reply && (cut.reply || cut.steps.length > 0)) {
    // It said something, and then the page ended.
    const said = { remark: true, reply: start.reply, at: start.since ?? start.at, ended: start.ended, tools: start.tools, steps: start.steps };
    return { earlier: [...(start.earlier ?? []), said, ...(end.earlier ?? [])], since: end.since ?? start.ended };
  }
  const whole = {
    reply: cut.reply || start.reply,
    tools: start.tools + cut.tools,
    steps: [...start.steps, ...cut.steps].slice(-MAX_STEPS),
  };
  const before = start.earlier ?? [];
  if (rest.length === 0) return { ...whole, earlier: before, since: start.since };
  return { earlier: [...before, { ...whole, at: start.since ?? start.at, ended: cut.ended }, ...(end.earlier ?? []).slice(1)] };
}

/** Puts an earlier page in front. */
export function withEarlierTurns(known: Replies, page: Replies): Replies {
  const [first, ...rest] = known.turns;
  const turns = withoutAsidesOf(page.turns, known.turns);
  const start = latestTurn(turns);
  if (!start || first.prompt) return { ...known, turns: [...turns, ...known.turns], more: page.more };
  const at = turns.indexOf(start);
  const joined: ReplyTurn = {
    ...first,
    prompt: start.prompt,
    at: start.at,
    from: start.from,
    ...joinParts(start, first),
  };
  return { ...known, turns: [...turns.slice(0, at), joined, ...turns.slice(at + 1), ...rest], more: page.more };
}

const TAKEN_UP_MS = 3000;
/**
 * Whether the agent left this turn for the next message, instead of having stopped before it came.
 * One that waited while it worked was sent before the end.
 */
export function wentOnWith(turn: Pick<ReplyTurn, "ended">, next: Pick<ReplyTurn, "at"> | undefined): boolean {
  if (!turn.ended || !next?.at) return false;
  return Date.parse(next.at) - Date.parse(turn.ended) < TAKEN_UP_MS;
}
