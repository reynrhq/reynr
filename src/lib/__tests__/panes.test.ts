import { describe, expect, it } from "vitest";
import { beside, brought, gridOf, mostPanes, neighbour, panesOf, pruned, putIn, splitInto, splitTo, swapNext, unsplit, without, withoutPane, type Panes } from "../panes";

const ids = (all: Panes[]) => all.map((p) => p.ids.map((i) => i ?? "?").join(""));
const of = (...names: string[]): Panes[] => names.map((n, key) => ({ key: -key - 1, ids: [...n].map((c) => (c === "?" ? null : c)), side: "right" }));

describe("a split", () => {
  it("begins with a pane that asks, and can stand the other way", () => {
    const one = splitTo([], "a", "right");
    expect(ids(one)).toEqual(["a?"]);
    const down = splitTo(one, "a", "down");
    expect([ids(down), down[0].side]).toEqual([["a?"], "down"]);
    // It is said again that there was little room for it.
    expect(down[0].key).not.toBe(one[0].key);
  });
  it("grows to four or eight, with room for it", () => {
    expect(ids(splitInto([], "a", 4))).toEqual(["a???"]);
    expect(ids(splitInto(of("ab"), "b", 4))).toEqual(["ab??"]);
    expect(ids(splitInto(of("abcde"), "b", 4))).toEqual(["abcde"]);
    expect([mostPanes(900, 900), mostPanes(1150, 900), mostPanes(1700, 900), mostPanes(4000, 1400), mostPanes(4000, 500)]).toEqual([4, 6, 8, 8, 4]);
  });
  it("takes one more task of any project", () => {
    expect(ids(beside([], "a", "b", "right", 4))).toEqual(["ab"]);
    expect(ids(beside(of("ab"), "a", "c", "right", 4))).toEqual(["abc"]);
    expect(ids(beside(of("a?b"), "a", "c", "right", 4))).toEqual(["acb"]);
    expect(ids(beside(of("abcd"), "a", "e", "right", 4))).toEqual(["abce"]);
    expect(ids(beside(of("abcd"), "d", "e", "right", 4))).toEqual(["abed"]);
    // One is never in two of them.
    expect(ids(beside(of("ab", "cd"), "a", "c", "right", 4))).toEqual(["abc"]);
    const same = of("ab");
    expect(beside(same, "a", "b", "right", 4)).toBe(same);
    expect(beside(same, "a", "b", "down", 4)[0].side).toBe("down");
    expect(beside(same, "a", "a", "right", 4)).toBe(same);
  });
  it("ends with its last but one", () => {
    expect(ids(without(of("abc"), "b"))).toEqual(["ac"]);
    expect(ids(without(of("ab"), "b"))).toEqual([]);
    expect(ids(without(of("a??"), "a"))).toEqual([]);
    const all = of("a?b");
    expect(ids(withoutPane(all, all[0], 1))).toEqual(["ab"]);
    expect(ids(unsplit(of("ab", "cd"), "a"))).toEqual(["cd"]);
    expect(ids(pruned(of("abc", "de"), (i) => i !== "b" && i !== "d"))).toEqual(["ac"]);
    const whole = of("ab");
    expect(pruned(whole, () => true)).toBe(whole);
  });
  it("goes on with the next one when one is closed", () => {
    const [p] = of("a?bc");
    expect([neighbour(p, "a"), neighbour(p, "b"), neighbour(p, "c"), neighbour(p, "x"), neighbour(null, "a")]).toEqual(["b", "c", "b", null, null]);
  });
  it("changes places", () => {
    const all = of("abc", "de");
    expect(ids(putIn(all, all[0], 0, "c"))).toEqual(["cba", "de"]);
    expect(ids(putIn(all, all[0], 0, "x"))).toEqual(["xbc", "de"]);
    expect(ids(putIn(all, all[0], 0, "d"))).toEqual(["dbc"]);
    expect(ids(swapNext(all, "a"))).toEqual(["bac", "de"]);
    expect(ids(swapNext(all, "c"))).toEqual(["cba", "de"]);
  });
});

describe("a task that comes to the front", () => {
  it("changes nothing when it is in a split", () => {
    const all = of("ab", "cd");
    expect(brought(all, "a", "b", true)).toBe(all);
    expect(brought(all, "a", "c", false)).toBe(all);
  });
  it("fills the pane that asks, also from another project, and the one that was pressed", () => {
    expect(ids(brought(of("a??"), "a", "x", false))).toEqual(["ax?"]);
    expect(ids(brought(of("a??"), "a", "x", false, 2))).toEqual(["a?x"]);
    expect(ids(brought(of("ab?"), "a", "x", true, 1))).toEqual(["abx"]);
  });
  it("takes the place of the one before in its own project, and is alone in another", () => {
    expect(ids(brought(of("ab"), "b", "x", true))).toEqual(["ax"]);
    const all = of("ab");
    expect(brought(all, "b", "x", false)).toBe(all);
    expect(panesOf(all, "x")).toBeNull();
    expect(brought(all, null, "x", true)).toBe(all);
    expect(brought(all, "a", null, true)).toBe(all);
  });
});

it("more than two stand in two full rows", () => {
  for (let n = 3; n <= 8; n++) {
    const { columns, at } = gridOf(n);
    const places = Array.from({ length: n }, (_, i) => at(i));
    for (const row of [1, 2]) {
      const inRow = places.filter((p) => p.row === row);
      expect(inRow.reduce((sum, p) => sum + p.span, 0)).toBe(columns);
      inRow.forEach((p, i) => expect(p.column).toBe(1 + i * p.span));
    }
  }
  expect([gridOf(4).columns, gridOf(8).columns, gridOf(7).columns]).toEqual([2, 4, 12]);
});
