import { expect, it } from "vitest";
import { copilotTook, copilotWaiting, messageWaits } from "../sendNow";

it("sees in each CLI that a message waits", () => {
  const codex = "• Working (3s • esc to interrupt)\n• Messages to be submitted after next tool call (press esc to interrupt and send\n  immediately)\n  ↳ second\n› Ask";
  expect(messageWaits(codex, "codex")).toBe(true);
  expect(messageWaits("• Working (3s • esc to interrupt)\n› Ask", "codex")).toBe(false);
  expect(messageWaits(" Steering · 1\n   1. second\n   └ ⌥↑ to edit\n  ⎋ Working…", "omp")).toBe(true);
  expect(messageWaits(" The Steering · 1 row\n  ⎋ Working…", "omp")).toBe(false);
  expect(messageWaits("  ❯ second message (pending · ↑ recall)             00:28", "copilot")).toBe(true);
  expect(messageWaits("  ❯ second message                                  00:28", "copilot")).toBe(false);
  expect(messageWaits("  ⎿  Queued · Ctrl+Enter to send now", "claude")).toBe(true);
});

it("reads all that waits in Copilot", () => {
  const bar = (l: string) => l.padEnd(83) + "┃";
  const screen = [
    bar("  ❯ SLOW first                                                             00:41"),
    bar(" ▀▀▀"),
    bar("  ❯ second message                                                         00:41"),
    bar(""),
    bar("    third line one"),
    bar("    goes on for more than eighty columns (pending · ↑"),
    bar("    recall)"),
    bar(" ▀▀▀"),
    " ~/work [⎇ main]",
  ].join("\n");
  expect(copilotWaiting(screen)).toBe("secondmessagethirdlineonegoesonformorethaneightycolumns");
  expect(copilotWaiting("  ❯ 둘째 글 (pending · ↑ recall)                                     00:41  ")).toBe("둘째글");
  expect(copilotWaiting("  ❯ SLOW first      00:41")).toBeNull();
});

// The lines are those Copilot 1.0.129 draws. The key can come just after it has taken the message up.
it("tells a message that Copilot has taken from one that it dropped", () => {
  const edge = ` ${"▀".repeat(80)}`;
  const foot = [" ~/work [⎇ main]", `╻${"▄".repeat(80)}`, "┃", `╹${"▀".repeat(80)}`];
  const said = (text: string) => [`  ❯ ${text.padEnd(70)}02:55`, edge];
  const running = [...said("first")];
  const took = (...lines: string[]) => copilotTook([...lines, ...foot].join("\n"), "go on");
  expect(took(...running, " ● x · moved to background", ...said("go on"), " An answer")).toBe(true);
  expect(took(...running, "  ❯ go on (pending · ↑ recall)                          02:55", edge)).toBe(false);
  expect(took(...running, " ● Operation cancelled by user")).toBe(false);
  // The same words were sent before, and that work was cancelled.
  expect(took(...said("go on"), " ● Operation cancelled by user")).toBe(false);
  expect(copilotTook([...running, "  ❯ go                                                    02:55", "", "    on", edge, ...foot].join("\n"), "go\n\non")).toBe(true);
});
