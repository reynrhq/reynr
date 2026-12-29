import type { GitCheckpoint, GitGraph, GraphCommit, GraphRecord, TurnInfo } from "./tauri";

export type GraphNode =
  | { id: string; kind: "now"; time: number }
  | { id: string; kind: "running"; time: number; turn: TurnInfo }
  | { id: string; kind: "record"; time: number; record: GraphRecord }
  | { id: string; kind: "commit"; time: number; commit: GraphCommit; records: { entry: GitCheckpoint; whole: boolean }[] };

/** A line in one row: from its top edge to its bottom edge, or to or from the circle of the row. */
export interface GraphLine {
  lane: number;
  part: "through" | "in" | "out";
  /** 0 for the branch of the folder that is looked at, and 1 to LANE_COLORS for the others. */
  color: number;
  /** Leads down from what isn't committed yet. */
  dashed: boolean;
}
export interface GraphRow {
  node: GraphNode;
  lane: number;
  color: number;
  lines: GraphLine[];
}
export interface GraphPicture {
  rows: GraphRow[];
  lanes: number;
  /** Records whose place isn't known: their folder is gone, and an older version made them. */
  unplaced: number;
}

export const NOW = "now";
export const LANE_COLORS = 5;
const LATEST = Number.MAX_SAFE_INTEGER;

/**
 * Puts what agents did, and the checkpoints, between the commits. A record stands on the branch its
 * folder was on: above the last commit that was there when it was made.
 */
export function drawGraph(graph: GitGraph, dirty: boolean): GraphPicture {
  const commits = new Map(graph.commits.map((c) => [c.id, c]));
  const headOf = new Map(graph.folders.map((f) => [f.root, f.head]));
  const byRef = new Map(graph.records.map((r) => [r.ref_name, r]));
  /** The commits of a branch from its newest one down, without those that were merged into it. */
  const chains = new Map<string, GraphCommit[]>();
  const chainOf = (tip: string): GraphCommit[] => {
    let chain = chains.get(tip);
    if (!chain) {
      chain = [];
      for (let c = commits.get(tip); c; c = commits.get(c.parents[0])) chain.push(c);
      chains.set(tip, chain);
    }
    return chain;
  };

  // What stands above each commit, by the commit (or the end of a branch) that is above it in turn.
  const between = new Map<string, { child: string | null; below: string | null; nodes: GraphNode[] }>();
  const put = (child: string | null, below: string | null, end: string, node: GraphNode) => {
    const key = `${child ?? `end ${end}`} ${below ?? ""}`;
    const at = between.get(key) ?? { child, below, nodes: [] };
    at.nodes.push(node);
    between.set(key, at);
  };
  /** False when it is older than what was read, or when nothing says where it was made. */
  const place = (node: GraphNode, root: string, head: string): "placed" | "older" | "unknown" => {
    const tip = headOf.get(root);
    let chain = tip ? chainOf(tip) : [];
    let end = root;
    if (head && !chain.some((c) => c.id === head)) {
      if (!commits.has(head)) return graph.more ? "older" : "unknown";
      // The folder went on to another branch since.
      const other = graph.commits.find((c) => c.refs.some((r) => r.kind === "branch") && chainOf(c.id).some((x) => x.id === head));
      chain = chainOf(other?.id ?? head);
      const tipId = other?.id ?? head;
      end = graph.folders.find((f) => f.head === tipId)?.root ?? tipId;
    } else if (tip === undefined) return "unknown";
    // Older versions did not write down the commit, so there only the time tells.
    let i = head ? chain.findIndex((c) => c.id === head) : 0;
    if (!head) while (i < chain.length && chain[i].time * 1000 > node.time) i++;
    if (i === chain.length && chain.length > 0 && chain[i - 1].parents.length > 0) return "older";
    put(chain[i - 1]?.id ?? null, chain[i]?.id ?? null, end, node);
    return "placed";
  };

  let unplaced = 0;
  for (const record of graph.records) {
    if (record.committed) continue;
    const time = record.turn?.ended_ms || record.created_at * 1000;
    if (place({ id: record.ref_name, kind: "record", time, record }, record.turn?.root ?? graph.root, record.head) === "unknown") unplaced++;
  }
  for (const turn of graph.running) {
    if (turn.root) place({ id: `running ${turn.session ?? turn.started_ms}`, kind: "running", time: LATEST - 1, turn }, turn.root, "");
  }
  if (dirty) place({ id: NOW, kind: "now", time: LATEST }, graph.root, "");

  const nodes = new Map<string, GraphNode>();
  const parents = new Map<string, string[]>();
  for (const commit of graph.commits) {
    const records = commit.turns.flatMap((t) => (byRef.has(t.ref_name) ? [{ entry: byRef.get(t.ref_name)!, whole: t.whole }] : []));
    nodes.set(commit.id, { id: commit.id, kind: "commit", time: commit.time * 1000, commit, records });
    parents.set(commit.id, [...commit.parents]);
  }
  let top = headOf.get(graph.root) ?? "";
  for (const [key, { child, below, nodes: list }] of between) {
    list.sort((a, b) => b.time - a.time);
    list.forEach((node, i) => {
      nodes.set(node.id, node);
      const next = list[i + 1]?.id ?? below;
      parents.set(node.id, next ? [next] : []);
    });
    if (child) parents.get(child)![0] = list[0].id;
    else if (key.startsWith(`end ${graph.root} `)) top = list[0].id;
  }

  // Everything above what it came from, and otherwise the newest first.
  const waits = new Map<string, number>();
  for (const list of parents.values()) for (const p of list) waits.set(p, (waits.get(p) ?? 0) + 1);
  const ready = [...nodes.values()].filter((n) => !waits.get(n.id));
  const order: GraphNode[] = [];
  while (ready.length > 0) {
    let best = 0;
    for (let i = 1; i < ready.length; i++) if (ready[i].time > ready[best].time) best = i;
    const [node] = ready.splice(best, 1);
    order.push(node);
    for (const p of parents.get(node.id)!) {
      const left = waits.get(p)! - 1;
      waits.set(p, left);
      if (left === 0 && nodes.has(p)) ready.push(nodes.get(p)!);
    }
  }

  // The branch that is looked at is always the first line.
  const own = new Set<string>();
  for (let id: string | undefined = top; id && nodes.has(id); id = parents.get(id)![0]) own.add(id);
  type Lane = { to: string; color: number; dashed: boolean } | null;
  const lanes: Lane[] = own.size > 0 ? [null] : [];
  const free = () => {
    for (let i = own.size > 0 ? 1 : 0; i < lanes.length; i++) if (!lanes[i]) return i;
    return lanes.push(null) - 1;
  };
  let widest = 1;
  let last = 0;
  /** The next one that no line beside it has. */
  const newColor = () => {
    for (let i = 0; i < LANE_COLORS; i++) {
      last = (last % LANE_COLORS) + 1;
      if (!lanes.some((l) => l?.color === last)) break;
    }
    return last;
  };
  const rows = order.map((node): GraphRow => {
    const mine = own.has(node.id);
    const coming = lanes.flatMap((l, i) => (l?.to === node.id ? [i] : []));
    const lane = mine ? 0 : (coming[0] ?? free());
    const color = mine ? 0 : coming.length > 0 ? lanes[lane]!.color : newColor();
    const lines: GraphLine[] = [];
    lanes.forEach((l, i) => l && lines.push({ lane: i, part: l.to === node.id ? "in" : "through", color: l.color, dashed: l.dashed }));
    for (const i of coming) lanes[i] = null;
    parents.get(node.id)!.forEach((to, i) => {
      let run = lane;
      if (i > 0) {
        // One that leads there already is joined.
        run = lanes.findIndex((l) => l?.to === to);
        if (run < 0) run = free();
      }
      const line = (lanes[run] ??= { to, color: i === 0 ? color : newColor(), dashed: node.kind === "now" });
      lines.push({ lane: run, part: "out", color: line.color, dashed: line.dashed });
    });
    widest = Math.max(widest, lane + 1, ...lines.map((l) => l.lane + 1));
    return { node, lane, color, lines };
  });
  return { rows, lanes: widest, unplaced };
}

/** The row that shows a record: its own, or the commit it went into. */
export const rowOf = (rows: GraphRow[], refName: string): GraphRow | undefined =>
  rows.find(({ node }) => node.id === refName || (node.kind === "commit" && node.records.some((r) => r.entry.ref_name === refName)));
