import { expect, it } from "vitest";
import { copilotWaiting, messageWaits } from "../sendNow";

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
