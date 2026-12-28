import type { SentMessage } from "./sentMessages";

const HINT = /^\s*Send or clear your message to answer\b/;
const RULE = /^\s*─{20,}\s*$/;
const plain = (text: string) => text.normalize("NFC").replace(/\s+/g, "");

/**
 * What is in the box of Claude Code, without its spaces, while a question waits behind it. That happens
 * when the question came just as a message was typed: the daemon then leaves out the Enter. Null unless
 * the screen says so and marks no answer, for Enter would choose that.
 */
export function heldText(screen: string): string | null {
  const lines = screen.split("\n").map((l) => l.trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const ends = lines.flatMap((l, i) => (RULE.test(l) ? [i] : [])).slice(-2);
  if (ends.length < 2 || lines.slice(ends[1] + 1).filter(Boolean).length > 3) return null;
  const [top, bottom] = ends;
  const box = lines.slice(top + 1, bottom);
  if (!/^❯\s/.test(box[0] ?? "")) return null;
  const hint = lines.slice(0, top).map((l) => HINT.test(l)).lastIndexOf(true);
  // The hint may go on in a second line.
  if (hint < 0 || lines.slice(hint + 1, top).filter(Boolean).length > 1) return null;
  const question = lines.slice(Math.max(0, hint - 24), hint);
  if (!question.some((l) => /^\s*1\. \S/.test(l)) || question.some((l) => /^\s*[❯›]\s*\d+\. /.test(l))) return null;
  return plain([box[0].slice(1), ...box.slice(1)].join("\n")) || null;
}

/** Whether that is exactly what the user sent from the chat last, alone or with those just before it. */
export function isHeld(screen: string, sent: SentMessage[]): boolean {
  const held = heldText(screen);
  if (held === null) return false;
  let words = "";
  for (const m of [...sent].reverse()) {
    words = plain(m.text) + words;
    if (words === held) return true;
  }
  return false;
}
