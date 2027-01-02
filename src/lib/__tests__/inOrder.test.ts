import { expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../backend", async (real) => ({
  ...(await real<typeof import("../backend")>()),
  // The first takes longest.
  invoke: async (_command: string, a: { cols: number }) => {
    await new Promise((r) => setTimeout(r, calls.length || a.cols !== 80 ? 0 : 60));
    calls.push(String(a.cols));
  },
}));

it("two sizes reach the program in the order they were sent", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  const { resizeSession } = await import("../tauri");
  await Promise.all([resizeSession("s1", 80, 24), resizeSession("s1", 120, 40)]);
  expect(calls).toEqual(["80", "120"]);
  vi.unstubAllGlobals();
});
