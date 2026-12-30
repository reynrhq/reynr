import { useEffect, useMemo, useRef, useState } from "react";
import { CheckpointItem, FileButton, formatRelativeTime, RecordDetail, turnTitle, type RecordProps } from "./CheckpointList";
import type { CommitMenu } from "./GitActions";
import { LineIcon, SessionKindIcon } from "./Icons";
import { cliName } from "../lib/clis";
import { drawGraph, rowOf, type GraphLine, type GraphNode, type GraphRow } from "../lib/graph";
import { displayCheckpointLabel, displaySessionTitle, tr } from "../lib/i18n";
import { getCheckpointChanges, type ChangedFile, type GitCheckpoint, type GitGraph } from "../lib/tauri";

const ROW = 46;
const MID = ROW / 2;
/** Of the branches, by their number in the picture. */
const COLORS = ["text-blue-400", "text-graph-1", "text-graph-2", "text-graph-3", "text-graph-4", "text-graph-5"];

/** Commits, branches, and what agents did between them, newest first. */
export function HistoryGraph({
  graph,
  focus,
  onMissing,
  onMore,
  onOpenNow,
  menu,
  ...record
}: RecordProps & {
  graph: GitGraph;
  menu: CommitMenu;
  focus: { refName: string } | null;
  /** What was asked for is not in the graph. The list can show it. */
  onMissing: () => void;
  onMore: () => void;
  onOpenNow: (path: string) => void;
}) {
  const { lang, files } = record;
  const [open, setOpen] = useState<string | null>(null);
  const dirty = files.length > 0;
  const { rows, lanes, unplaced } = useMemo(() => drawGraph(graph, dirty), [graph, dirty]);

  // What was just saved is opened once it has been read.
  const done = useRef<object | null>(null);
  const missingRef = useRef(onMissing);
  missingRef.current = onMissing;
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!focus || done.current === focus) return;
    const row = rowOf(rows, focus.refName);
    if (!row) {
      const timer = window.setTimeout(() => missingRef.current(), 3000);
      return () => window.clearTimeout(timer);
    }
    done.current = focus;
    setOpen(row.node.id);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-node="${CSS.escape(row.node.id)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [focus, rows]);

  // Many branches move closer together, so that the words keep their room.
  const step = lanes < 5 ? 20 : Math.max(7, 80 / (lanes - 1));
  const x = (lane: number) => 18 + Math.min(lane, 14) * step;
  const width = x(lanes - 1) + 18;

  return (
    <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-1.5 pt-1.5 pb-2" data-graph>
      {rows.map((row) => (
        <Row
          key={row.node.id}
          {...record}
          row={row}
          x={x}
          width={width}
          root={record.root}
          here={graph.root}
          open={open === row.node.id}
          onToggle={() => setOpen((prev) => (prev === row.node.id ? null : row.node.id))}
          onOpenNow={onOpenNow}
          menu={menu}
        />
      ))}
      {graph.more && (
        <button type="button" onClick={onMore} className="reynr-btn reynr-btn-small w-full mt-2">
          {tr(lang, "이전 커밋 더 보기", "Show older commits")}
        </button>
      )}
      {unplaced > 0 && (
        <p className="px-2 pt-2 text-[11px] text-zinc-500 leading-relaxed">
          {tr(lang, `어느 커밋에서 했는지 알 수 없는 기록이 ${unplaced}개 있습니다.`, `${unplaced} record(s) can't be placed, because it isn't known at which commit they were made.`)}
        </p>
      )}
    </div>
  );
}

function Row({
  row,
  x,
  width,
  here,
  open,
  onToggle,
  onOpenNow,
  menu,
  ...record
}: RecordProps & {
  menu: CommitMenu;
  row: GraphRow;
  x: (lane: number) => number;
  width: number;
  /** Top folder of the repository or worktree that is looked at. */
  here: string;
  open: boolean;
  onToggle: () => void;
  onOpenNow: (path: string) => void;
}) {
  const { lang } = record;
  const { node, lane, lines } = row;
  const { title, sub, refs, icon, work, own } = describe(node, lang);
  const at = x(lane);
  const below = lines.filter((l) => l.part !== "in");
  const color = own ?? COLORS[row.color];
  const hollow = node.kind === "now" || (node.kind === "commit" && node.commit.parents.length > 1 && !icon);
  return (
    <div data-node={node.id} onContextMenu={node.kind === "commit" ? (e) => menu.onContextMenu(e, node.commit) : undefined} className={`group relative rounded-lg ${open ? "bg-zinc-800/50" : ""}`}>
      <svg aria-hidden="true" width={width} height={ROW} className="absolute left-0 top-0 pointer-events-none" fill="none" strokeWidth="2">
        {lines.map((l) => (
          <Line key={`${l.part}${l.lane}`} line={l} from={x(l.lane)} node={at} />
        ))}
      </svg>
      {/* Goes on beside what was opened, however high that is. */}
      {open &&
        below.map((l) => (
          <span
            key={`${l.part}${l.lane}`}
            aria-hidden="true"
            className={`absolute bottom-0 border-l-2 pointer-events-none border-current ${l.dashed ? "border-dashed" : ""} ${COLORS[l.color]}`}
            style={{ left: x(l.lane) - 1, top: ROW }}
          />
        ))}
      <span
        aria-hidden="true"
        className={`absolute z-10 rounded-full border-2 border-current flex items-center justify-center pointer-events-none [&>svg]:text-zinc-950 ${color} ${hollow ? "bg-zinc-900" : "bg-current"}`}
        style={icon ? { left: at - 11, top: MID - 11, width: 22, height: 22 } : { left: at - 6, top: MID - 6, width: 12, height: 12 }}
      >
        {icon}
      </span>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        title={title}
        className="w-full flex flex-col justify-center pr-2.5 rounded-lg text-left hover:bg-zinc-800/40 transition"
        style={{ height: ROW, paddingLeft: width }}
      >
        <span className="w-full min-w-0 flex items-center gap-1.5">
          <span className="min-w-0 truncate text-[13px] text-zinc-100">{title}</span>
          {refs.slice(0, 2).map((r) => (
            <span key={`${r.kind}${r.name}`} title={r.name} className={`shrink-0 max-w-24 truncate px-1.5 rounded-md bg-current/15 text-[11px] leading-[18px] ${r.kind === "tag" ? "text-graph-mark" : COLORS[row.color]}`}>
              {r.name}
            </span>
          ))}
          {refs.length > 2 && (
            <span title={refs.map((r) => r.name).join("\n")} className="shrink-0 text-[11px] text-zinc-500">
              +{refs.length - 2}
            </span>
          )}
        </span>
        <span className="w-full truncate text-xs text-zinc-500">
          {sub}
          {work && <span className="text-sky-400">{sub ? " · " : ""}{work}</span>}
        </span>
      </button>
      {node.kind === "commit" && (
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={tr(lang, "이 커밋으로 할 일", "Actions for this commit")}
          title={tr(lang, "이 커밋으로 할 일", "Actions for this commit")}
          onClick={(e) => menu.onButton(e.currentTarget, node.commit)}
          className={`reynr-icon-btn absolute right-1 bg-zinc-800! ${open ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
          style={{ top: MID - 12 }}
        >
          <LineIcon name="more" />
        </button>
      )}
      {open && (
        <div className="pr-1 pb-1.5" style={{ paddingLeft: width - 8 }}>
          <Opened node={node} here={here} onOpenNow={onOpenNow} {...record} />
        </div>
      )}
    </div>
  );
}

function Line({ line, from, node }: { line: GraphLine; from: number; node: number }) {
  const d =
    line.part === "through"
      ? `M${from} 0V${ROW}`
      : line.part === "in"
        ? from === node ? `M${from} 0V${MID}` : `M${from} 0C${from} ${MID * 0.7} ${node} ${MID * 0.3} ${node} ${MID}`
        : from === node ? `M${from} ${MID}V${ROW}` : `M${node} ${MID}C${node} ${MID * 1.7} ${from} ${MID * 1.3} ${from} ${ROW}`;
  return <path d={d} stroke="currentColor" strokeDasharray={line.dashed ? "3 4" : undefined} className={COLORS[line.color]} />;
}

const agentIcon = (command: string | null | undefined) => <SessionKindIcon command={command ?? undefined} className="w-3 h-3" />;

function describe(node: GraphNode, lang: RecordProps["lang"]) {
  const isKo = lang === "ko";
  const when = (seconds: number) => formatRelativeTime(seconds, isKo);
  const plain = { refs: [] as { name: string; kind: string }[], work: null as string | null, own: null as string | null };
  if (node.kind === "now") return { ...plain, title: tr(lang, "커밋하지 않은 변경", "Uncommitted changes"), sub: tr(lang, "지금", "Now"), icon: null };
  if (node.kind === "running") {
    const { turn } = node;
    return { ...plain, title: displaySessionTitle(lang, turn.title), sub: cliName(turn.command), icon: agentIcon(turn.command), own: "text-sky-400", work: tr(lang, "작업 중", "Working") };
  }
  if (node.kind === "record") {
    const { turn, label, created_at } = node.record;
    if (!turn) return { ...plain, title: displayCheckpointLabel(lang, label), sub: `${tr(lang, "체크포인트", "Checkpoint")} · ${when(created_at)}`, icon: <LineIcon name="flag" className="w-3 h-3" />, own: "text-graph-mark" };
    const undone = turn.kind === "undo";
    return {
      ...plain,
      title: turnTitle(turn, isKo),
      sub: `${undone ? tr(lang, "되돌리기", "Undo") : displaySessionTitle(lang, turn.title)} · ${when(created_at)}${turn.interrupted ? tr(lang, " · 중단됨", " · interrupted") : ""}`,
      own: undone ? "text-zinc-500" : null,
      icon: undone ? <LineIcon name="restore" className="w-3 h-3" /> : agentIcon(turn.command),
    };
  }
  const { commit, records } = node;
  const agents = [...new Set(records.flatMap(({ entry }) => (entry.turn?.kind === "turn" && entry.turn.command ? [entry.turn.command] : [])))];
  const who = agents.length > 0 ? agents.map(cliName).join(", ") : commit.mine ? tr(lang, "직접", "By you") : commit.author;
  return { ...plain, title: commit.title, sub: `${who} · ${when(commit.time)}`, refs: commit.refs, icon: agents.length > 0 ? agentIcon(agents[0]) : null };
}

function Opened({ node, here, onOpenNow, ...record }: RecordProps & { node: GraphNode; here: string; onOpenNow: (path: string) => void }) {
  const { lang, files } = record;
  if (node.kind === "now")
    return (
      <ul className="max-h-72 overflow-y-auto">
        {files.map((f) => (
          <li key={f.path} className="flex rounded-lg text-xs hover:bg-zinc-800/50 transition">
            <FileButton lang={lang} file={f} onClick={() => onOpenNow(f.path)} />
          </li>
        ))}
      </ul>
    );
  if (node.kind === "running")
    return <p className="px-2 pb-1 text-xs text-zinc-500 leading-relaxed">{tr(lang, "작업이 끝나면 바뀐 파일을 보고 되돌릴 수 있습니다.", "When it is done you can see the changed files and undo them.")}</p>;
  if (node.kind === "record") return <RecordDetail {...record} cp={node.record} elsewhere={isElsewhere(node.record, here)} />;
  // The commit of one task and nothing else is that task.
  const only = node.records.length === 1 && node.records[0].whole ? node.records[0].entry : null;
  return (
    <>
      <p className="px-2 pb-1 text-[11px] text-zinc-500 select-text">
        <span className="font-mono">{node.commit.id.slice(0, 8)}</span> · {node.commit.author}
      </p>
      {only ? <RecordDetail {...record} cp={only} elsewhere={isElsewhere(only, here)} /> : <CommitDetail {...record} node={node} here={here} />}
    </>
  );
}

const isElsewhere = (cp: GitCheckpoint, here: string) => !!cp.turn && cp.turn.root !== here;

function CommitDetail({ node, here, ...record }: RecordProps & { node: Extract<GraphNode, { kind: "commit" }>; here: string }) {
  const { lang, root, active, onOpen } = record;
  const { id, title, parents } = node.commit;
  const [files, setFiles] = useState<ChangedFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let left = false;
    getCheckpointChanges(root, id, false)
      .then((list) => !left && setFiles(list))
      .catch((err) => !left && setError(String(err)));
    return () => void (left = true);
  }, [root, id]);
  const own = node.records.filter(({ entry }) => !isElsewhere(entry, here));
  return (
    <div className="space-y-1.5">
      {error ? (
        <p className="px-2 text-[11px] text-rose-300">{error}</p>
      ) : !files ? (
        <p className="px-2 text-[11px] text-zinc-500">{tr(lang, "불러오는 중…", "Loading…")}</p>
      ) : files.length === 0 ? (
        <p className="px-2 text-[11px] text-zinc-500">{tr(lang, "바뀐 파일이 없습니다.", "No changed files.")}</p>
      ) : (
        <ul className="max-h-72 overflow-y-auto" aria-label={parents.length > 1 ? tr(lang, "병합하며 들어온 파일", "Files that came with the merge") : undefined}>
          {files.map((f) => (
            <li key={f.path} className={`flex rounded-lg text-xs transition ${active?.path === f.path && active.refName === id ? "bg-zinc-800" : "hover:bg-zinc-800/50"}`}>
              <FileButton lang={lang} file={f} onClick={() => onOpen(f.path, { refName: id, label: title, since: false, commit: true })} />
            </li>
          ))}
        </ul>
      )}
      {own.length > 0 && (
        <div>
          <p className="px-2 pt-1 pb-0.5 text-[11px] text-zinc-500">{tr(lang, "이 커밋에 들어간 작업", "Tasks in this commit")}</p>
          {own.map(({ entry }) => (
            <CheckpointItem key={entry.ref_name} {...record} cp={entry} open={open === entry.ref_name} onToggle={() => setOpen((prev) => (prev === entry.ref_name ? null : entry.ref_name))} />
          ))}
        </div>
      )}
    </div>
  );
}
