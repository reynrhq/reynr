import { describe, expect, it } from "vitest";
import { beginsWithin, stillPending } from "../sentMessages";

const turn = (at: string, prompt: string) => ({ at, prompt });
const first = turn("1", "fix it");

it("shows a message until the record has it", () => {
  const sent = [{ text: "and the  tests", after: "1", waiting: true, at: 0 }];
  expect(stillPending(sent, [first])).toEqual(sent);
  expect(stillPending(sent, [first, turn("2", "something typed in the terminal")])).toEqual(sent);
  expect(stillPending(sent, [first, turn("2", "and the tests")])).toEqual([]);
});

it("does not take an older turn with the same words for it", () => {
  const sent = [{ text: "fix it", after: "1", waiting: true, at: 0 }];
  expect(stillPending(sent, [first])).toEqual(sent);
});

it("lets any new turn replace a message to a free agent", () => {
  expect(stillPending([{ text: "/review", after: "1", waiting: false, at: 0 }], [first, turn("2", "Review the code")])).toEqual([]);
});

it("does not take the turn of the message before for the one of the next", () => {
  const before = { text: "hello", after: "1", waiting: true, at: 0 };
  for (const text of ["run it", "hello"]) {
    const next = { text, after: "1", waiting: false, at: 1 };
    expect(stillPending([before, next], [first, turn("2", "hello")])).toEqual([next]);
    expect(stillPending([before, next], [first, turn("2", "hello"), turn("3", text)])).toEqual([]);
  }
});

it("knows a dropped file name again, whose Hangul the record writes another way", () => {
  const text = '"/Users/me/Desktop/스크린샷 1.png" 왜 이래?';
  const sent = [{ text: text.normalize("NFD"), after: "1", waiting: true, at: 0 }];
  expect(sent[0].text).not.toBe(text);
  expect(stillPending(sent, [first, turn("2", text)])).toEqual([]);
});

it("takes the messages before one that was taken up as taken up too", () => {
  const sent = ["written another way", "and the tests", "last"].map((text) => ({ text, after: "1", waiting: true, at: 0 }));
  expect(stillPending(sent, [first, turn("2", "Another way"), turn("3", "and the tests")])).toEqual([sent[2]]);
});

it("does not wait again for a command when the chat is opened later", () => {
  const m = (text: string, waiting = false) => ({ text, after: null, waiting, at: 1000 });
  expect(beginsWithin([m("/clear")], 1500)).toBe(2000);
  expect(beginsWithin([m("/clear")], 60_000)).toBe(0);
  expect(beginsWithin([m("Sort them")], 3000)).toBe(6000);
  expect(beginsWithin([m("and this", true)], 60_000)).toBe(8000);
});

it("does not wait for a question that omp answered beside the conversation", () => {
  const at = "2026-12-27T17:00:00.000Z";
  const working = turn(at, "long work");
  const aside = (prompt: string, seconds: number) => ({ at: new Date(Date.parse(at) + seconds * 1000).toISOString(), prompt, aside: true });
  const sent = [
    { text: "then this", after: at, waiting: true, at: Date.parse(at) + 4000 },
    { text: "/btw  why so?", after: at, waiting: true, at: Date.parse(at) + 5000 },
  ];
  // It stands before the turn that goes on.
  expect(stillPending(sent, [aside("? why so?", 5), working])).toEqual([sent[0]]);
  expect(stillPending(sent, [aside("? why so?", -60), working])).toEqual(sent);
});

it("knows a message that Copilot joined with the one before it", () => {
  const sent = [
    { text: "two", after: "1", waiting: true, at: 0 },
    { text: "three", after: "1", waiting: false, at: 1 },
  ];
  expect(stillPending(sent, [first, turn("2", "two\n\nthree")])).toEqual([]);
  expect(stillPending(sent, [first, turn("2", "two")])).toEqual([sent[1]]);
  // The same words again are not in it yet.
  const again = [sent[0], { ...sent[1], text: "two" }];
  expect(stillPending(again, [first, turn("2", "two")])).toEqual([again[1]]);
});

describe("a picture", () => {
  const ONE = '"/var/folders/x/T/스크린샷 오전 1.18.38.png"', TWO = "/tmp/b.png";
  const wait = (...texts: string[]) => texts.map((text, i) => ({ text, after: "1", waiting: true, at: i }));
  const after = (...prompts: string[]) => [{ prompt: "work", at: "1" }, ...prompts.map((prompt, i) => ({ prompt, at: String(i + 2) }))];
  it.each([
    ["Claude Code", "[Image #4]", "[Image #5] [Image #6]"],
    ["Codex", '<image name=[Image #1] path="/tmp/codex-clipboard-1.png">\n\n</image>\n\n[Image #1]', '<image name=[Image #1] path="/a.png">\n</image>\n<image name=[Image #2] path="/b.png">\n</image>\n[Image #1] [Image #2]'],
    ["Copilot", "[image: 스크린샷 오전 1.18.38.png]", "[image: a.png] [image: b.png]"],
    ["omp", ONE, `${ONE} ${TWO}`],
  ])("sent alone is known again as %s records it", (_, one, two) => {
    const sent = wait(ONE, `${ONE} ${TWO}`);
    expect(stillPending(sent, after())).toEqual(sent);
    expect(stillPending(sent, after(one))).toEqual([sent[1]]);
    expect(stillPending(sent, after(one, two))).toEqual([]);
  });
  it("still waits when only the one before it was taken up, whatever that had in it", () => {
    const sent = wait(`${ONE} ${TWO}`, ONE);
    expect(stillPending(sent, after("[Image #1] [Image #2]"))).toEqual([sent[1]]);
    const same = wait("ok", "ok");
    expect(stillPending(same, after("ok"))).toEqual([same[1]]);
  });
  it("is known with its words", () => {
    expect(stillPending(wait(`look ${ONE}`), after("look [Image #1]"))).toEqual([]);
    expect(stillPending(wait(`look ${ONE}`), after(`look ${ONE}`))).toEqual([]);
  });
});
