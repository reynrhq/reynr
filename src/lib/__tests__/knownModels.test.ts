import { beforeEach, describe, expect, it, vi } from "vitest";
import { readList } from "../cliList";
import { forgetLoaded, keepLevels, keepList, knownFor, knownLevels, knownList, noteShown, noteUsed } from "../knownModels";
import screens from "./screens/lists.json";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  forgetLoaded();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});

describe("the models and levels a CLI showed last", () => {
  const list = readList(screens["claude /model"], "claude")!;
  it("are there again after the app was started again", () => {
    keepList("claude", list, 0);
    keepLevels("claude\nOpus", ["low", "high"]);
    forgetLoaded();
    expect(knownList("claude")!.list.items).toEqual(list.items);
    expect(knownLevels("claude\nOpus")).toEqual(["low", "high"]);
    expect(knownList("codex")).toBeUndefined();
  });
  describe("for a task", () => {
    const items = [["Default (recommended)", "Use the default model (currently Opus 5.6) · Best"], ["Opus", "Opus 5.6 · Best"], ["Sonnet", "Sonnet 5.6 · Daily"]].map(([label, note], i) => ({ label, note, checked: null, used: i === 2 }));
    const known = { list: { ...list, items, current: 2, adjust: "medium effort" }, start: 0 };
    const of = (id: string) => { const l = knownFor(known, id, 9).list; return [l.items.find((i) => i.used)?.label, l.adjust]; };
    it("mark the model of that task and not the one another task used last", () => {
      noteShown("a", "Sonnet 5.6 · high");
      expect(of("a")).toEqual(["Sonnet", "high"]);
      noteUsed("b", { ...list, items: items.map((i, n) => ({ ...i, used: n === 0 })) });
      noteShown("b", "Opus 5.6 · medium");
      expect(of("b")).toEqual(["Default (recommended)", "medium"]);
    });
    it("mark none where two choices are that model and it is not known which was taken", () => {
      noteShown("c", "Opus 5.6");
      expect(of("c")).toEqual([undefined, null]);
    });
    it("stay as they were where the task says nothing, or a name that is not in the list", () => {
      noteShown("d", "Something else");
      expect(of("d")).toEqual(["Sonnet", "medium effort"]);
      expect(of("e")).toEqual(["Sonnet", "medium effort"]);
    });
    it("tell models apart whose names begin alike", () => {
      const codex = { list: { ...known.list, adjust: null, items: ["GPT-5.4", "GPT-5.4 mini"].map((label, i) => ({ label, note: "", checked: null, used: i === 1 })), current: 1 }, start: 0 };
      noteShown("f", "gpt-5.4 high");
      expect(knownFor(codex, "f", 9).list.items.map((i) => i.used)).toEqual([true, false]);
    });
  });
  it("keep nothing of what stands around the models", () => {
    keepList("claude", { ...list, about: "me@example.com" }, 0);
    expect([...store.values()].join()).not.toContain("example.com");
  });
  it("are not used when they can't be read", () => {
    for (const bad of ["{", '{"lists":{"claude":{"start":0}},"levels":{"x":"low"}}', "[]"]) {
      store.set("reynr.knownModels.v1", bad);
      forgetLoaded();
      expect(knownList("claude")).toBeUndefined();
      expect(knownLevels("x")).toBeUndefined();
    }
  });
});
