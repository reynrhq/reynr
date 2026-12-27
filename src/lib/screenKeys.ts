type Arrow = "A" | "B" | "C" | "D";

/** What a key sends to a page of a CLI. Null leaves it to the app: shortcuts, and what the page has no use for. */
export function keyFor(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, arrow: (to: Arrow) => string): string | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const named: Record<string, string> = {
    ArrowUp: arrow("A"),
    ArrowDown: arrow("B"),
    ArrowRight: arrow("C"),
    ArrowLeft: arrow("D"),
    Enter: "\r",
    Escape: "\x1b",
    Tab: e.shiftKey ? "\x1b[Z" : "\t",
    Backspace: "\x7f",
    PageUp: "\x1b[5~",
    PageDown: "\x1b[6~",
  };
  if (named[e.key]) return named[e.key];
  // Its keys are Latin letters, whatever the keyboard is set to.
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (letter && !/^[a-z]$/i.test(e.key)) return e.shiftKey ? letter : letter.toLowerCase();
  return /^[\x20-\x7e]$/.test(e.key) ? e.key : null;
}

/** Whether the page says what Tab does there, at its end. In many it does nothing. */
export const usesTab = (page: string): boolean => /(?<![+\w])tab\b|⇥/i.test(page.trimEnd().split("\n").slice(-6).join("\n"));
