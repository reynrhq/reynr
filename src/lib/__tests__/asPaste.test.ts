import { expect, it } from "vitest";
import { asPaste, registerTerminal } from "../terminalText";

const terminal = (bracketedPasteMode: boolean) => ({ modes: { bracketedPasteMode }, onWriteParsed: () => ({ dispose() {} }), parser: { registerCsiHandler: () => ({ dispose() {} }) } }) as never;

it("gives a message to an agent as one paste, also when it is a single line", () => {
  registerTerminal("agent", terminal(true));
  expect(asPaste("agent", "one line", true)).toBe("\x1b[200~one line\x1b[201~");
  expect(asPaste("agent", "a\x1b[201~b", true)).toBe("\x1b[200~a[201~b\x1b[201~");
  // A command for a shell is typed as before.
  expect(asPaste("agent", "npm test")).toBe("npm test");
  expect(asPaste("agent", "a\nb")).toBe("\x1b[200~a\nb\x1b[201~");
  registerTerminal("plain", terminal(false));
  expect(asPaste("plain", "one line", true)).toBe("one line");
});
