import { useEffect, useSyncExternalStore } from "react";
import { movedConversation, saveMovedConversation, saveLastConversation, lastConversation } from "./knownConversations";
import { sentTo } from "./sentMessages";
import { readEarlierReplies, readReplies, type AgentStatus, type Replies } from "./tauri";
import { conversationText, type ReplyCli } from "./terminalText";
import { withEarlierTurns, withKnownTurns } from "./turns";

interface Entry {
  data: Replies | null | undefined;
  known: string | null;
  busy: boolean;
  readAt: number;
  /** When a list was last open. Another conversation may have been chosen in it. */
  listAt: number;
  cli?: ReplyCli;
  cwd?: string;
  /** The folder of the conversation that was just opened and is still looked for; see `followElsewhere`. */
  elsewhere: string | null;
}

/** How long to look for another conversation once a list has closed; the CLI draws it a moment later. */
const AFTER_LIST_MS = 6000;

/** What was read for each session, shared by the answers page and the activity line. */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function entryOf(sessionId: string): Entry {
  let entry = entries.get(sessionId);
  if (!entry) entries.set(sessionId, (entry = { data: undefined, known: lastConversation(sessionId) ?? movedConversation(sessionId), busy: false, readAt: 0, listAt: 0, elsewhere: null }));
  return entry;
}

async function read(sessionId: string, cli: ReplyCli, cwd: string, quick: boolean, status: AgentStatus) {
  const entry = entryOf(sessionId);
  if (entry.busy || (quick && Date.now() - entry.readAt < 1000)) return;
  entry.busy = true;
  let next: Replies | null | undefined;
  try {
    // Nothing was said yet under the id the CLI gives now, so what it came with may still be the one.
    const known = entry.data?.turns.length === 0 ? (movedConversation(sessionId) ?? entry.known) : entry.known;
    const taken = [...entries].flatMap(([id, e]) => (id !== sessionId && e.data?.turns.length ? [e.data.id] : []));
    const screen = conversationText(sessionId);
    if (!screen) entry.listAt = Date.now();
    if (entry.elsewhere !== null) {
      const opened = screen ? await readReplies(sessionId, cli, cwd, screen, entry.known, false, false, taken, entry.elsewhere) : null;
      if (!opened?.turns.length) return;
      entry.elsewhere = null;
      if (opened.id === entry.known) return;
      saveMovedConversation(sessionId, opened.id);
      saveLastConversation(sessionId, opened.id);
      entry.known = opened.id;
      entry.data = opened;
      return listeners.forEach((notify) => notify());
    }
    const same = quick && Date.now() - entry.listAt > AFTER_LIST_MS;
    // An older conversation is not taken for the one at work, for the same words may just have been sent again.
    // Codex goes on by itself with one that got no answer, once it is chosen in a list. Nothing was sent then.
    const chosen = Date.now() - entry.listAt <= AFTER_LIST_MS && sentTo(sessionId).length === 0;
    const works = (status === "working" || status === "blocked") && !chosen;
    const found = await readReplies(sessionId, cli, cwd, screen, known, same || !screen, works, taken);
    next = withKnownTurns(entry.data, withoutLeft(sessionId, found));
    if (next?.turns.length && next.id !== lastConversation(sessionId)) saveLastConversation(sessionId, next.id);
    entry.known = next?.id ?? entry.known;
  } catch {
    next = entry.data ?? null;
  } finally {
    entry.busy = false;
    entry.readAt = Date.now();
  }
  if (JSON.stringify(next) !== JSON.stringify(entry.data)) {
    entry.data = next;
    listeners.forEach((notify) => notify());
  }
}

const LOOK_ELSEWHERE_MS = 8000;
/**
 * A conversation of another folder was opened in this task. Shows it, and gives the time of its last
 * message; null when it can't be told for sure which one it is.
 */
export async function followElsewhere(sessionId: string, folder: string): Promise<{ last: string | null } | null> {
  const entry = entryOf(sessionId);
  const { cli, cwd } = entry;
  if (!cli || !cwd) return null;
  entry.elsewhere = folder;
  for (const end = Date.now() + LOOK_ELSEWHERE_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 400))) {
    await read(sessionId, cli, cwd, false, "idle");
    if (entry.elsewhere === null) return { last: entry.data?.turns[entry.data.turns.length - 1]?.at ?? null };
  }
  entry.elsewhere = null;
  return null;
}

/**
 * omp writes down that it went back only with the next message. Until then the turns from that place on
 * are left out here, `count` of them.
 */
export function leaveOut(sessionId: string, prompt: string, count: number): void {
  leftOut.set(sessionId, { prompt, count });
  const entry = entryOf(sessionId);
  entry.data = withoutLeft(sessionId, entry.data);
  listeners.forEach((notify) => notify());
}
const leftOut = new Map<string, { prompt: string; count: number; from?: number; to?: number }>();
function withoutLeft<T extends Replies | null | undefined>(sessionId: string, replies: T): T {
  const left = leftOut.get(sessionId);
  if (!left || !replies) return replies;
  if (left.from === undefined) {
    const asked = replies.turns.filter((t) => !t.aside && t.prompt);
    const first = asked[asked.length - left.count];
    if (first?.prompt.replace(/\s+/g, "") !== left.prompt.replace(/\s+/g, "")) return replies;
    left.from = first.from;
    left.to = asked[asked.length - 1].from;
  }
  return { ...replies, turns: replies.turns.filter((t) => t.from < left.from! || t.from > left.to!) };
}

/** Puts the turns before the ones shown in front of them. */
export async function readEarlier(sessionId: string, cli: ReplyCli, cwd: string) {
  const entry = entryOf(sessionId);
  const shown = entry.data;
  if (!shown?.turns.length) return;
  const page = await readEarlierReplies(cli, cwd, shown.id, shown.turns[0].from);
  const now = entry.data;
  // It may have been read again in the meantime.
  if (!page || now?.id !== shown.id || now.turns[0]?.from !== shown.turns[0].from) return;
  entry.data = withEarlierTurns(now, page);
  listeners.forEach((notify) => notify());
}

/** Reads earlier pages until the turn at `from` is shown. */
export async function readEarlierUntil(sessionId: string, cli: ReplyCli, cwd: string, from: number) {
  for (;;) {
    const shown = entryOf(sessionId).data;
    const first = shown?.turns[0];
    if (!shown?.more || !first || first.from <= from) return;
    await readEarlier(sessionId, cli, cwd);
    if (entryOf(sessionId).data?.turns[0]?.from === first.from) return;
  }
}

export function forgetConversation(sessionId: string) {
  entries.delete(sessionId);
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

/**
 * The conversation a CLI saved for this session. Read once per status change, and again every
 * `every` milliseconds. Not read at all while `enabled` is false.
 */
export function useConversation(
  session: { sessionId: string; cli: ReplyCli; cwd: string; status: AgentStatus },
  enabled: boolean,
  every: number | null
): Replies | null | undefined {
  const { sessionId, cli, cwd, status } = session;
  useEffect(() => {
    Object.assign(entryOf(sessionId), { cli, cwd });
  }, [sessionId, cli, cwd]);
  useEffect(() => {
    if (!enabled) return;
    void read(sessionId, cli, cwd, false, status);
    // The CLI writes its record a moment after the status changes.
    const again = setTimeout(() => void read(sessionId, cli, cwd, false, status), 1200);
    return () => clearTimeout(again);
  }, [sessionId, cli, cwd, status, enabled]);
  useEffect(() => {
    if (!enabled || every === null) return;
    const timer = setInterval(
      () => void read(sessionId, cli, cwd, entryOf(sessionId).known !== null, status),
      every
    );
    return () => clearInterval(timer);
  }, [sessionId, cli, cwd, status, enabled, every]);
  return useSyncExternalStore(subscribe, () => entries.get(sessionId)?.data);
}
