type Arrow = "A" | "B" | "C" | "D";

/** The letters a page says do something together with Ctrl. Ctrl+C would end the CLI, and Ctrl+K is the app's on Windows. */
export const ctrlKeysOf = (page: string): string[] =>
  [...new Set([...page.trimEnd().split("\n").slice(-6).join("\n").matchAll(/(?:\bctrl[+-]|⌃)([a-z])\b(?! →| \[)/gi)].map((m) => m[1].toLowerCase()))].filter((l) => l !== "c" && l !== "k");
export const ctrlKey = (letter: string): string => String.fromCharCode(letter.charCodeAt(0) - 96);

/** What a key sends to a page of a CLI. Null leaves it to the app: shortcuts, and what the page has no use for. */
export function keyFor(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, arrow: (to: Arrow) => string, named?: string): string | null {
  const own = /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase();
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && own && ctrlKeysOf(named ?? "").includes(own)) return ctrlKey(own);
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const byName: Record<string, string> = {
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
  if (byName[e.key]) return byName[e.key];
  // Its keys are Latin letters, whatever the keyboard is set to.
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (letter && !/^[a-z]$/i.test(e.key)) return e.shiftKey ? letter : letter.toLowerCase();
  return /^[\x20-\x7e]$/.test(e.key) ? e.key : null;
}

/** Whether the page says what Tab does there, at its end. In many it does nothing. */
export const usesTab = (page: string): boolean => /(?<![+\w])tab\b|⇥/i.test(page.trimEnd().split("\n").slice(-6).join("\n"));
