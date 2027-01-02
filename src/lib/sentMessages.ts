import { partsOfMessage } from "./pictures";
import { saveJson } from "./storage";
import type { ReplyTurn } from "./tauri";

/** A message sent from the chat that the CLI has not written to its record yet. */
export interface SentMessage {
  text: string;
  /** The last turn when it was sent (`ReplyTurn.at`). */
  after: string | null;
  /** Sent while the agent worked: it is taken up at the next step. */
  waiting: boolean;
  /** When it was sent, in ms. */
  at: number;
}

/** Commands such as /clear never get an answer. A skill does, and starts to work before this. */
const COMMAND_MS = 2500;
const MESSAGE_MS = 8000;
/** How long an agent that is free now may still take to begin with these, or its record to show them. */
export const beginsWithin = (sent: SentMessage[], now: number): number =>
  Math.max(
    0,
    ...sent.map((m) =>
      m.waiting ? MESSAGE_MS : m.text.startsWith("/") ? m.at + COMMAND_MS - now : Math.max(m.at + MESSAGE_MS - now, 1500)
    )
  );

const KEY = "reynr.sentWaiting.v1";
const isSent = (v: unknown): v is SentMessage => {
  const m = v as SentMessage | null;
  return typeof m === "object" && m !== null && typeof m.text === "string" && (m.after === null || typeof m.after === "string") && typeof m.waiting === "boolean" && typeof m.at === "number";
};
function load(): Map<string, SentMessage[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Map((Array.isArray(saved) ? saved : []).filter((e): e is [string, SentMessage[]] => Array.isArray(e) && typeof e[0] === "string" && Array.isArray(e[1]) && e[1].every(isSent)));
  } catch {
    return new Map();
  }
}

/**
 * Kept while the chat is not on the screen, such as when the user looks at the terminal. Those that wait
 * for the agent are also kept when the app is closed: the CLI still has them and shows them nowhere else.
 */
const kept = load();
export const sentTo = (sessionId: string): SentMessage[] => kept.get(sessionId) ?? [];
export function keepSent(sessionId: string, sent: SentMessage[]): void {
  if (sent.length > 0) kept.set(sessionId, sent);
  else kept.delete(sessionId);
  const waiting = [...kept].map(([id, all]) => [id, all.filter((m) => m.waiting)] as const).filter(([, all]) => all.length > 0);
  if (waiting.length > 0) saveJson(KEY, waiting.slice(-50));
  else localStorage.removeItem(KEY);
}

export const PICTURE = "\u{fffc}";
/**
 * The same whichever way it is written. macOS writes the Hangul of file names in parts (NFD), and the CLIs
 * record it whole. A picture is sent as its path, and recorded as `[Image #1]` by Claude Code, as that with
 * an `<image>` before it by Codex, and as `[image: name.png]` by Copilot.
 */
export const plainMessage = (text: string) =>
  partsOfMessage(text.normalize("NFC").replace(/<image\b[^>]*>|<\/image>/g, " "))
    .map((p) => (p.picture ? PICTURE : p.text.replace(/\[Image #\d+\]|\[image: [^\]\n]+\]/g, PICTURE)))
    .join("")
    .replace(/\s*\u{fffc}\s*/gu, PICTURE)
    .replace(/\s+/g, " ")
    .trim();

const CLOCK_MS = 2000;
export function stillPending(all: SentMessage[], turns: Pick<ReplyTurn, "prompt" | "at" | "aside">[]): SentMessage[] {
  // omp answers these beside the conversation, before those that wait for the agent.
  const asides = turns.filter((t) => t.aside);
  const sent = all.filter((m) => !asides.some((t) => plainMessage(t.prompt) === plainMessage(m.text).replace(/^(?:\/btw|\?) */, "? ") && Date.parse(t.at ?? "") > m.at - CLOCK_MS));
  const last = turns[turns.length - 1]?.at ?? null;
  const since = (m: SentMessage) => turns.slice(turns.findIndex((t) => t.at === m.after) + 1).filter((t) => !t.aside);
  // A turn is used up by the messages it was made of: the next one can have the same words, or just a picture too.
  const left = new Map(turns.map((t) => [t, plainMessage(t.prompt)]));
  const found = new Map<SentMessage, (typeof turns)[number] | undefined>();
  for (const m of sent) {
    const words = plainMessage(m.text);
    const turn = since(m).find((t) => left.get(t)!.includes(words));
    if (turn) left.set(turn, left.get(turn)!.replace(words, () => ""));
    found.set(m, turn);
  }
  const turnOf = (m: SentMessage) => found.get(m);
  // They are taken up in order, so all before one that was are done, however the CLI wrote them.
  const done = sent.reduce((n, m, i) => (last !== m.after && m.waiting && turnOf(m) ? i : n), -1);
  return sent.filter((m, i) => {
    if (last === m.after) return true;
    if (m.waiting) return i > done;
    // Any new turn is the one of a message that was sent to a free agent, except those of the messages before.
    const before = sent.slice(0, i);
    const others = new Set(before.map(turnOf));
    // Copilot makes one turn of those that wait together.
    const rest = (t: Pick<ReplyTurn, "prompt">) =>
      before.filter((b) => turnOf(b) === t).reduce((left, b) => left.replace(plainMessage(b.text), () => ""), plainMessage(t.prompt));
    return since(m).every((t) => others.has(t) && !rest(t).includes(plainMessage(m.text)));
  });
}
