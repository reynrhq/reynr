import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { registerTerminal, terminalText } from "../terminalText";

/** A terminal whose lines can be changed one by one, as they arrive from a CLI in pieces. */
function terminal() {
  const lines = ["1. one", "2. two"];
  const handlers: Record<string, (p: number[]) => boolean> = {};
  const term = {
    buffer: { active: { get length() { return lines.length; }, getLine: (y: number) => ({ translateToString: () => lines[y] }) } },
    parser: { registerCsiHandler: (id: { final: string }, what: (p: number[]) => boolean) => ((handlers[id.final] = what), { dispose: () => delete handlers[id.final] }) },
  } as unknown as Terminal;
  return { lines, term, send: (final: "h" | "l", mode = 2026) => handlers[final]?.([mode]) };
}

describe("a screen that is being drawn", () => {
  afterEach(() => vi.useRealTimers());
  it("is read as it was until all of it is there", () => {
    const t = terminal();
    const stop = registerTerminal("s", t.term);
    expect(terminalText("s")).toBe("1. one\n2. two");
    t.send("h");
    t.lines[0] = "2. two";
    expect(terminalText("s")).toBe("1. one\n2. two");
    t.lines[1] = "3. three";
    t.send("l");
    expect(terminalText("s")).toBe("2. two\n3. three");
    // Another mode says nothing about drawing.
    t.send("h", 2004);
    t.lines[1] = "4. four";
    expect(terminalText("s")).toBe("2. two\n4. four");
    stop();
  });
  it("is read again when the CLI never says that it is done", () => {
    vi.useFakeTimers();
    const t = terminal();
    const stop = registerTerminal("s", t.term);
    terminalText("s");
    t.send("h");
    t.lines[0] = "gone";
    expect(terminalText("s")).toContain("1. one");
    vi.advanceTimersByTime(1100);
    expect(terminalText("s")).toContain("gone");
    stop();
  });
});
