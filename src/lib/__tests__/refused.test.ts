import { expect, it } from "vitest";
import { isRefused } from "../refused";

it("knows a message that Copilot left in its box", () => {
  const screen = (box: string) => ` ● Managed account policy is still loading. Please wait a moment\n   and try again.\n\n╻${"▄".repeat(20)}\n┃ ${box}\n╹${"▀".repeat(20)}\n / commands`;
  expect(isRefused(screen("hello there"), "hello there")).toBe(true);
  // It was sent, or something else is written there now.
  expect(isRefused(screen(""), "hello there")).toBe(false);
  expect(isRefused(screen("another"), "hello there")).toBe(false);
  expect(isRefused(screen("hello there").replace("still loading", "loaded"), "hello there")).toBe(false);
});
