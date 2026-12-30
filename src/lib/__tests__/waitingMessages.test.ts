import { expect, it } from "vitest";
import { boxHolds, codexBox, copilotBox } from "../cliBox";
import { allWait } from "../waitingMessages";

it("knows when every message waits", () => {
  const omp = " Steering · 1\n   1. first\n   └ ⌥↑ to edit\n  ⎋ Working…";
  expect(allWait(omp, "omp", ["first"])).toBe(true);
  expect(allWait(omp, "omp", ["first", "second"])).toBe(false);
  const claude = "❯ first\n  ⎿  Queued · ctrl+enter to send now";
  expect(allWait(claude, "claude", ["first"])).toBe(true);
  expect(allWait(claude, "claude", ["first", "second"])).toBe(false);
  expect(allWait("  ❯ first (pending · ↑ recall)                 01:01", "copilot", ["first"])).toBe(true);
  expect(allWait("  ❯ first (pending · ↑ recall)                 01:01", "copilot", ["first", "second"])).toBe(false);
});

it("reads the box of Copilot and of Codex", () => {
  const copilot = `  ❯ asked\n╻${"▄".repeat(20)}\n┃ one\n┃ \n┃ two\n╹${"▀".repeat(20)}\n ◎ Working ctrl+c interrupt`;
  expect(copilotBox(copilot)).toBe("onetwo");
  expect(boxHolds(copilot, "copilot", "one\n\ntwo")).toBe(true);
  expect(boxHolds(copilot, "copilot", "one")).toBe(false);
  const codex = "› asked\n\n• ANSWER\n\n› two words\n  and more\n\n  m medium · ~/work";
  expect(codexBox(codex)).toBe("twowordsandmore");
});
