import { expect, it } from "vitest";
import { readQuestion } from "../cliQuestion";
import { heldText, isHeld } from "../heldMessage";
// Screens of the real Claude Code.
import screens from "./screens/questions.json";

const sent = (...texts: string[]) => texts.map((text) => ({ text, after: null, waiting: true, at: 0 }));
const held = screens["claude-held"];
const change = (from: RegExp, to: string) => {
  expect(held).toMatch(from);
  return held.replace(from, to);
};
const BOX = /❯\shello m1x2/;
const LONG = "이 부분도 같이 고쳐 주고 테스트까지 돌려서 결과를 알려 주세요. 길어서 두 줄이 되는 글입니다 m1x2";

it("knows a message of the chat that a question holds back", () => {
  expect(isHeld(held, sent("hello m1x2"))).toBe(true);
  expect(isHeld(screens["claude-held-wrapped"], sent(LONG))).toBe(true);
  expect(isHeld(screens["claude-held-lines"], sent("first\nsecond line m1x2"))).toBe(true);
  // The daemon types messages that came at once as one.
  expect(isHeld(screens["claude-held-lines"], sent("older", "first", "second line m1x2"))).toBe(true);
});

it("leaves anything else in the box to the user", () => {
  expect(isHeld(held, [])).toBe(false);
  expect(isHeld(held, sent("hello"))).toBe(false);
  expect(isHeld(held, sent("hello m1x2 and more"))).toBe(false);
  expect(isHeld(held, sent("hello m1x2", "a later one"))).toBe(false);
  expect(isHeld(change(BOX, "❯ hello m1x2 typed on"), sent("hello m1x2"))).toBe(false);
  expect(isHeld(change(BOX, "❯ [Pasted text #1 +9 lines]"), sent("hello m1x2"))).toBe(false);
});

it("never takes a question that Enter would answer for one", () => {
  // The same screen with an answer marked, or without the words that say the box comes first.
  expect(heldText(change(/^ {3}1\. Yes/m, " ❯ 1. Yes"))).toBeNull();
  expect(heldText(change(/.*Send or clear.*/, ""))).toBeNull();
  expect(heldText(change(BOX, "❯"))).toBeNull();
  for (const [name, screen] of Object.entries(screens)) if (readQuestion(screen, name.split("-")[0] as "claude")) expect(heldText(screen), name).toBeNull();
});
