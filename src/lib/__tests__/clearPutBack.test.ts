import { beforeEach, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ screen: "", sent: [] as { text: string; at: number }[], typed: [] as string[] }));
vi.mock("../terminalText", async (real) => ({
  ...(await real<typeof import("../terminalText")>()),
  terminalText: () => now.screen,
  boxIsEmpty: () => false,
}));
vi.mock("../sentMessages", async (real) => ({ ...(await real<typeof import("../sentMessages")>()), sentTo: () => now.sent }));
vi.mock("../tauri", async (real) => ({
  ...(await real<typeof import("../tauri")>()),
  writeSession: async (_id: string, data: string) => void now.typed.push(data),
}));
const { clearPutBack } = await import("../stopAgent");

const rule = "─".repeat(60);
const box = (text: string) => `${rule}\n❯ ${text}\n${rule}\n  hint`;

beforeEach(() => {
  now.typed = [];
  now.screen = box("run the tests");
});

it("leaves a message alone that waited long behind a question and is only now on its way in", async () => {
  now.sent = [{ text: "run the tests", at: Date.now() - 60_000 }];
  setTimeout(() => (now.screen = box("")), 500);
  expect(await clearPutBack("s1", "claude", ["run the tests"])).toBeNull();
  expect(now.typed).toEqual([]);
});

it("empties the box of one that the CLI had written down and put back", async () => {
  now.sent = [];
  expect(await clearPutBack("s1", "claude", ["run the tests"])).toBe("run the tests");
  expect(now.typed).toEqual(["\x03"]);
}, 10_000);

// omp writes it to its record first and takes it out of its box a moment later.
it("leaves one alone that is in the record already but not yet out of the box", async () => {
  now.sent = [{ text: "run the tests", at: Date.now() }];
  setTimeout(() => (now.sent = []), 150);
  setTimeout(() => (now.screen = box("")), 450);
  expect(await clearPutBack("s1", "claude", ["run the tests"])).toBeNull();
  now.screen = box("run the tests");
  setTimeout(() => (now.screen = box("")), 150);
  expect(await clearPutBack("s1", "claude", ["run the tests"])).toBeNull();
  expect(now.typed).toEqual([]);
});
