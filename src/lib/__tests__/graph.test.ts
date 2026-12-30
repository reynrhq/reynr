import { describe, expect, it } from "vitest";
import { drawGraph, NOW, rowOf } from "../graph";
import type { GitGraph, GraphCommit, GraphRecord, TurnInfo } from "../tauri";

const commit = (id: string, time: number, parents: string[] = [], more: Partial<GraphCommit> = {}): GraphCommit => ({
  id, time, parents, title: id, author: "a", mine: true, refs: [], turns: [], ...more,
});
const turn = (root: string, ended: number): TurnInfo => ({
  kind: "turn", title: "Claude", command: "claude", session: "s", root, started_ms: ended * 1000 - 500, ended_ms: ended * 1000, files: 1, names: ["a"], together: [], interrupted: false,
} as TurnInfo);
const record = (id: string, time: number, head = "", root = "/p", more: Partial<GraphRecord> = {}): GraphRecord => ({
  id, ref_name: id, label: id, created_at: time, commit: id, turn: turn(root, time), head, committed: false, ...more,
});
const graph = (more: Partial<GitGraph>): GitGraph => ({
  key: "k", root: "/p", commits: [], more: false, folders: [{ root: "/p", head: "c3", branch: "main" }], records: [], running: [], doing: null, sync: { remote: false, upstream: null, ahead: 0, behind: 0 }, ...more,
});
const line = [commit("c3", 30, ["c2"]), commit("c2", 20, ["c1"]), commit("c1", 10)];
const ids = (g: GitGraph, dirty = false) => drawGraph(g, dirty).rows.map((r) => r.node.id);

/** Every line that leaves a row has to arrive in the next one, in the same place. */
function unbroken(g: GitGraph, dirty = false) {
  const { rows } = drawGraph(g, dirty);
  const down = (i: number) => [...new Set(rows[i].lines.filter((l) => l.part !== "in").map((l) => l.lane))].sort();
  const up = (i: number) => [...new Set(rows[i].lines.filter((l) => l.part !== "out").map((l) => l.lane))].sort();
  for (let i = 1; i < rows.length; i++) expect(up(i), `row ${i}`).toEqual(down(i - 1));
  expect(up(0)).toEqual([]);
}

describe("drawGraph", () => {
  it("puts records between the commits they were made between", () => {
    const g = graph({ commits: line, records: [record("after", 35, "c3"), record("mid", 25, "c2"), record("old", 15)] });
    expect(ids(g, true)).toEqual([NOW, "after", "c3", "mid", "c2", "old", "c1"]);
    unbroken(g, true);
    expect(drawGraph(g, true).lanes).toBe(1);
  });

  it("goes by the commit the folder was at, not by the clock", () => {
    // The author's clock was ahead.
    expect(ids(graph({ commits: line, records: [record("r", 12, "c3")] }))).toEqual(["r", "c3", "c2", "c1"]);
  });

  it("shows a record that went into a commit there and not twice", () => {
    const commits = [commit("c3", 30, ["c2"], { turns: [{ ref_name: "r", whole: true }] }), ...line.slice(1)];
    const { rows } = drawGraph(graph({ commits, records: [record("r", 25, "c2", "/p", { committed: true })] }), false);
    expect(rows).toHaveLength(3);
    expect(rowOf(rows, "r")?.node.id).toBe("c3");
  });

  it("keeps the branch that is looked at in the first lane, and merges in the others", () => {
    const g = graph({
      commits: [
        commit("s2", 40, ["s1"], { refs: [{ name: "side", kind: "branch" }] }),
        commit("m", 35, ["b", "s1"]),
        commit("s1", 30, ["a"]),
        commit("b", 25, ["a"]),
        commit("a", 10),
      ],
      folders: [{ root: "/p", head: "m", branch: "main" }, { root: "/w", head: "s2", branch: "side" }],
      records: [record("there", 45, "s2", "/w"), record("here", 46, "m")],
      running: [{ ...turn("/w", 0), session: "x" }],
    });
    const { rows, lanes, unplaced } = drawGraph(g, true);
    const lane = Object.fromEntries(rows.map((r) => [r.node.id, r.lane]));
    expect([lane[NOW], lane.here, lane.m, lane.b, lane.a]).toEqual([0, 0, 0, 0, 0]);
    expect([lane["running x"], lane.there, lane.s2, lane.s1]).toEqual([1, 1, 1, 1]);
    expect([lanes, unplaced]).toEqual([2, 0]);
    const color = Object.fromEntries(rows.map((r) => [r.node.id, r.color]));
    expect([color[NOW], color.m, color.b, color.a]).toEqual([0, 0, 0, 0]);
    expect(color.s2).toBeGreaterThan(0);
    expect(color.s1).toBe(color.s2);
    unbroken(g, true);
  });

  it("still places a record whose folder is gone, when its commit is known", () => {
    const g = graph({ commits: line, records: [record("gone", 21, "c2", "/gone"), record("lost", 21, "", "/gone")] });
    expect(ids(g)).toEqual(["c3", "gone", "c2", "c1"]);
    expect(drawGraph(g, false).unplaced).toBe(1);
  });

  it("puts a record made on a commit that is gone nowhere", () => {
    expect(drawGraph(graph({ commits: line, records: [record("r", 25, "rebased")] }), false).unplaced).toBe(1);
  });

  it("leaves out what is older than the commits that were read", () => {
    const g = graph({ commits: line.slice(0, 2), more: true, records: [record("old", 5)] });
    expect(ids(g)).toEqual(["c3", "c2"]);
    expect(drawGraph(g, false).unplaced).toBe(0);
    unbroken(g);
  });

  it("works before the first commit", () => {
    const g = graph({ folders: [{ root: "/p", head: "", branch: "main" }], records: [record("r", 5)] });
    expect(ids(g, true)).toEqual([NOW, "r"]);
    unbroken(g, true);
  });

  it("has no broken line in a tangle of merges", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 40; round++) {
      const commits: GraphCommit[] = [];
      for (let i = 0; i < 40; i++) {
        const parents = i === 0 ? [] : [...new Set([rand(3), rand(6)].slice(0, 1 + rand(2)).map((back) => `c${Math.max(0, i - 1 - back)}`))];
        commits.unshift(commit(`c${i}`, i * 10, parents));
      }
      const records = [5, 17, 30].map((i) => record(`r${i}`, i * 10 + 5, `c${i}`));
      const g = graph({ commits, records, folders: [{ root: "/p", head: "c39", branch: "main" }, { root: "/w", head: "c37", branch: "x" }] });
      unbroken(g, true);
      const { rows } = drawGraph(g, true);
      expect(rows).toHaveLength(44);
      // Lines side by side can be told apart as long as there are enough colours.
      for (const { lines } of rows) {
        const down = new Map(lines.filter((l) => l.part !== "in").map((l) => [l.lane, l.color]));
        if (down.size <= 5) expect(new Set(down.values()).size).toBe(down.size);
      }
    }
  });
});
