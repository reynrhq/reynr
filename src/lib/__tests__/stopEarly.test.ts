import { expect, it, vi } from "vitest";
import screens from "./screens/questions.json";

const now = vi.hoisted(() => ({ screen: "", typed: [] as { data: string; box: string }[] }));
vi.mock("../terminalText", async (real) => ({
  ...(await real<typeof import("../terminalText")>()),
  terminalText: () => now.screen,
  boxIsEmpty: () => false,
}));
vi.mock("../tauri", async (real) => ({
  ...(await real<typeof import("../tauri")>()),
  writeSession: async (_id: string, data: string) => void now.typed.push({ data, box: claudeBox(now.screen) }),
}));
const { claudeBox, stopAgent } = await import("../stopAgent");

const rule = "─".repeat(60);
const box = (text: string) => `${rule}\n❯ ${text}\n${rule}\n  hint`;

// Claude Code says that it works a moment before the message leaves its box, and ignores Esc until then.
it("stops a message only once the CLI has taken it", async () => {
  now.screen = box("run the tests");
  setTimeout(() => (now.screen = box("")), 250);
  setTimeout(() => (now.screen = box("run the tests")), 700);
  expect(await stopAgent("s1", "claude", ["run the tests"])).toBe("run the tests");
  expect(now.typed).toEqual([
    { data: "\x1b", box: "" },
    { data: "\x03", box: "runthetests" },
  ]);
}, 10_000);

it("presses nothing when a question comes up meanwhile", async () => {
  now.typed = [];
  now.screen = box("run the tests");
  setTimeout(() => (now.screen = screens["claude-ask"]), 200);
  expect(await stopAgent("s1", "claude", ["run the tests"])).toBeNull();
  expect(now.typed).toEqual([]);
}, 10_000);
