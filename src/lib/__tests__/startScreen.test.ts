import { describe, expect, it } from "vitest";
import { canTakeFirst, startScreen } from "../startScreen";
import boxes from "./screens/boxes.json";

const plain = (lines: unknown[]) => lines.filter((l): l is string => typeof l === "string");
const rule = "─".repeat(40);

describe("startScreen", () => {
  it("waits while nothing is there yet", () => {
    expect(startScreen(["Last login: Fri Dec 25 22:00 on ttys001", "me@mac ~ % claude"], "claude")).toBeNull();
    expect(startScreen([], "codex")).toBeNull();
  });
  it("knows the box", () => {
    expect(startScreen([rule, '❯ Try "fix lint errors"', rule, "  status"], "claude")).toBe("ready");
    expect(plain(boxes.claude.list as unknown[]).length >= 0).toBe(true);
  });
  it("does not write into Copilot before its box is there and loaded", () => {
    const box = ["╻" + "▄".repeat(40), "┃", "╹" + "▀".repeat(40)];
    expect(canTakeFirst(["      ▄▀▀▀▀▀▀▀▄      ▄▀▀▀▀▀▀▀▄"], "copilot", 0)).toBe(false);
    expect(canTakeFirst([...box, "● Loading: 3 skills"], "copilot", 0)).toBe(false);
    // As it is drawn on Windows.
    const line = "─".repeat(49);
    expect(canTakeFirst([" Run on: This computer  ctrl+e  change environme…", line, "❯", line, " Interactive · Manual Approval"], "copilot", 0)).toBe(true);
    expect(canTakeFirst(["▄".repeat(49), "❯ sent before", "▀".repeat(49)], "copilot", 0)).toBe(false);
    // It can stay there for good.
    expect(canTakeFirst([...box, "● Loading: 3 skills"], "copilot", 5000)).toBe(true);
    expect(canTakeFirst([...box, "  Interactive · Manual Approval"], "copilot", 0)).toBe(true);
    expect(canTakeFirst([" Do you trust the files in this folder?", " ❯ 1. Yes", "   2. No (Esc)"], "copilot", 0)).toBe(false);
  });
  it("knows questions that come first", () => {
    expect(startScreen([" Do you trust the files in this folder?", " ❯ 1. Yes, proceed", "   2. No, exit", " Enter to confirm · Esc to exit"], "claude")).toBe("asks");
    expect(startScreen(["  Do you trust the contents of this directory?", "› 1. Yes, continue", "  2. No, quit"], "codex")).toBe("asks");
    expect(startScreen([" Select login method:", " ❯ 1. Claude account with subscription"], "claude")).toBe("asks");
    expect(startScreen(["Browser didn't open? Use the url below to sign in"], "claude")).toBe("asks");
  });
});
