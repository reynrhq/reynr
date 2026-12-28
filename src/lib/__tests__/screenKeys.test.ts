import { expect, it } from "vitest";
import { readList } from "../cliList";
import { keyFor } from "../screenKeys";
import { isCutOff } from "../terminalText";
import { isPage } from "../useCliList";
import screens from "./screens/lists.json";

const key = (k: string, code = "", more = {}) => keyFor({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more }, (to) => `\x1b[${to}`);

it("sends the keys of a page as a terminal does", () => {
  expect(["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft"].map((k) => key(k))).toEqual(["\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D"]);
  expect([key("Enter"), key("Escape"), key("Tab"), key("Tab", "", { shiftKey: true }), key(" "), key("/")]).toEqual(["\r", "\x1b", "\t", "\x1b[Z", " ", "/"]);
  expect(key("ㅅ", "KeyT")).toBe("t");
  expect(key("Process", "KeyT")).toBe("t");
  expect(key("k", "KeyK", { metaKey: true })).toBeNull();
  expect(key("Shift")).toBeNull();
});

it("draws a page with tabs, but not signing in", () => {
  const config = readList(screens["claude /config"], "claude");
  expect(isPage(config, "/config")).toBe(true);
  expect(isPage(config, "/login")).toBe(false);
  expect(isPage({ ...config!, about: "Paste code here if prompted" }, null)).toBe(false);
  expect(isPage(readList(screens["claude /model"], "claude"), "/model")).toBe(false);
});

it("knows a page of Copilot whose end is out of view", () => {
  const row = `│ ${"x".padEnd(80)} │`;
  expect(isCutOff(Array(9).fill(row).join("\n"))).toBe(true);
  expect(isCutOff([...Array(9).fill(row), "╰────╯", " esc close"].join("\n"))).toBe(false);
  expect(readList(Array(9).fill(row).join("\n"), "copilot")?.kind).toBe("other");
});

it("sends Ctrl with a letter only where the page names it", () => {
  const press = (code: string, page: string, more = {}) => keyFor({ key: "ㄱ", code, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, ...more }, () => "", page);
  const page = "Settings\n/ search · enter edit · ctrl+r reset · ctrl+e editor · esc close";
  expect(press("KeyR", page)).toBe("\x12");
  expect(press("KeyR", "type to search · ⌃R reload · ⎋ close")).toBe("\x12");
  expect(press("KeyA", page)).toBeNull();
  expect(press("KeyR", page, { metaKey: true })).toBeNull();
  expect(press("KeyC", "ctrl+c exit")).toBeNull();
});
