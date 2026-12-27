import { expect, it } from "vitest";
import { failureReason } from "../failure";
import { listIsOpen } from "../terminalText";

it("says why an agent stopped, in the words of its CLI", () => {
  expect(failureReason([], "claude", "You've hit your 5-hour limit")).toBe("You've hit your 5-hour limit");
  expect(failureReason([], "omp", `429 {"type":"error","error":{"type":"rate_limit_error","message":"You've hit \\"it\\""}}`)).toBe(`You've hit "it"`);
  expect(failureReason(["› go", "", "■ You’ve hit your usage limit.", "Try again at 2:02 AM.", "", "› Ask"], "codex", null)).toBe("You’ve hit your usage limit. Try again at 2:02 AM.");
  expect(failureReason([" ✗ 429 You've hit your limit", " ~/work [⎇ main]"], "copilot", null)).toBe("429 You've hit your limit");
  expect(failureReason(["nothing"], "copilot", null)).toBeNull();
});

it("does not take the note about a used-up limit for a list", () => {
  const rule = "─".repeat(40);
  expect(listIsOpen(`${rule}\n❯\n${rule}\n  ⚠ Usage limit reached · limit resets 2:02am\n    Continuing automatically at 2:02am · esc to cancel\n  ⏸ manual mode on · ← for agents`)).toBe(false);
});
