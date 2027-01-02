import { useCallback, useEffect, useRef, useState } from "react";
import { UndoneNote } from "./UndoneNote";
import { CheckpointList, turnTitle, type RecordProps } from "./CheckpointList";
import { useGitActions } from "./GitActions";
import { HistoryGraph } from "./HistoryGraph";
import type { CheckpointCompare } from "../lib/fileTabs";
import type { Project } from "../lib/projects";
import { displayCheckpointLabel } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import {
  createGitCheckpoint,
  getCheckpointChanges,
  getGitGraph,
  listGitCheckpoints,
  restoreGitCheckpoint,
  revertGitFile,
  undoGitTurn,
  type GitCheckpoint,
  type GitGraph,
} from "../lib/tauri";
import { noteBroughtBack, noteUndone, useUndone } from "../lib/undone";
import type { GitStatusApi } from "../lib/useGitStatus";

type View = "graph" | "list" | "checkpoints";
const VIEW_KEY = "reynr.historyView.v1";
const MORE_COMMITS = 200;

/** The last one that was answered. The panel is made anew each time its tab opens. */
let answered = 0;

function loadView(): View {
  const saved = localStorage.getItem(VIEW_KEY);
  return saved === "list" || saved === "checkpoints" ? saved : "graph";
}

export interface HistoryPanelProps {
  lang: UiLanguage;
  project: Project;
  git: GitStatusApi;
  refreshTrigger: number;
  /** An agent is changing this folder, so nothing is put back under it. */
  agentBusy: boolean;
  graphRequest: number;
  /** Entry to open and scroll to. */
  focus: { refName: string } | null;
  active: (CheckpointCompare & { path: string }) | null;
  onOpen: (path: string, checkpoint: CheckpointCompare) => void;
  /** Opens a file that changed since the last commit. */
  onOpenNow: (path: string) => void;
  /** Opens the place where a commit is made. */
  onCommit: () => void;
  onSaved: (cp: GitCheckpoint) => void;
  onNotice: (title: string, body: string) => void;
  /** Agents that can still be told about an undo. */
  agents: string[];
  onWritten: (sessionId: string) => void;
}

/** What agents changed and the checkpoints the user saved, newest first. */
export function HistoryPanel({
  lang,
  project,
  git,
  refreshTrigger,
  agentBusy,
  focus,
  graphRequest,
  active,
  onOpen,
  onOpenNow,
  onCommit,
  onSaved,
  onNotice,
  agents,
  onWritten,
}: HistoryPanelProps) {
  const isKo = lang === "ko";
  const root = project.path;
  const { refresh } = git;
  const [entries, setEntries] = useState<GitCheckpoint[] | null>(null);
  const [view, setView] = useState<View>(loadView);
  const [graph, setGraph] = useState<GitGraph | null>(null);
  const [limit, setLimit] = useState(MORE_COMMITS);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef(root);
  rootRef.current = root;

  const untold = useUndone().filter((u) => agents.includes(u.sessionId) && entries?.some((e) => e.ref_name === u.refName));

  const load = useCallback(async () => {
    const list = await listGitCheckpoints(root).catch(() => null);
    if (list && rootRef.current === root) setEntries(list);
  }, [root]);

  const keyRef = useRef<string | null>(null);
  const loadGraph = useCallback(async () => {
    if (view !== "graph") return;
    try {
      const next = await getGitGraph(root, limit, keyRef.current);
      if (!next || rootRef.current !== root) return;
      keyRef.current = next.key;
      setGraph(next);
    } catch (err) {
      if (rootRef.current === root) setError(String(err));
    }
  }, [root, limit, view]);
  useEffect(() => {
    keyRef.current = null;
    setGraph(null);
    setLimit(MORE_COMMITS);
  }, [root]);
  const show = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    if (graphRequest === answered) return;
    answered = graphRequest;
    setView("graph");
  }, [graphRequest]);

  useEffect(() => {
    void load();
    // Another window or the background daemon adds entries too.
    const timer = setInterval(() => document.hasFocus() && void load(), 5000);
    return () => clearInterval(timer);
  }, [load, refreshTrigger]);
  useEffect(() => {
    void loadGraph();
    const timer = setInterval(() => document.hasFocus() && void loadGraph(), 5000);
    return () => clearInterval(timer);
  }, [loadGraph, refreshTrigger]);

  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(String(err));
    }
    await Promise.all([refresh(), load(), loadGraph()]);
    setBusy(false);
  };

  const gitActions = useGitActions({ lang, root, graph: view === "graph" ? graph : null, busy, agentBusy, act, agent: agents[0] ?? null, onWritten, onOpenNow, changed: git.files.length, onCommit });

  const backedUp = isKo ? "직전 상태는 체크포인트로 저장했습니다." : "The previous state was saved as a checkpoint.";
  const nameOf = (cp: GitCheckpoint) => (cp.turn ? turnTitle(cp.turn, isKo) : displayCheckpointLabel(lang, cp.label));

  const undo = async (cp: GitCheckpoint, skipConflicts: boolean): Promise<string[]> => {
    let conflicts: string[] = [];
    await act(async () => {
      const result = await undoGitTurn(root, cp.ref_name, skipConflicts);
      if (result.conflicts.length > 0 && !skipConflicts) {
        conflicts = result.conflicts;
        return;
      }
      const again = cp.turn?.kind === "undo";
      if (cp.turn && !again && result.undone > 0) {
        const paths = (await getCheckpointChanges(root, cp.ref_name, false).catch(() => []))
          .map((f) => f.path)
          .filter((p) => !result.conflicts.includes(p));
        noteUndone({ refName: cp.ref_name, sessionId: cp.turn.session ?? "", paths, reverse: result.ref_name });
      } else if (again) {
        noteBroughtBack(cp.ref_name);
      }
      onNotice(
        result.undone === 0
          ? isKo
            ? "되돌릴 내용이 없습니다"
            : "Nothing to undo"
          : again
            ? isKo
              ? "되돌리기를 취소했습니다"
              : "Undo reversed"
            : isKo
              ? "이 작업만 되돌렸습니다"
              : "Undid this task",
        result.undone === 0
          ? nameOf(cp)
          : isKo
            ? `파일 ${result.undone}개 · 기록에서 다시 취소할 수 있습니다.`
            : `${result.undone} file(s) · You can reverse it in History.`
      );
    });
    return conflicts;
  };

  const shown = entries?.filter((cp) => view !== "checkpoints" || !cp.turn) ?? null;
  const record: RecordProps = {
    lang,
    root,
    files: git.files,
    busy,
    agentBusy,
    active,
    onOpen,
    onUndo: undo,
    onRestore: (cp) =>
      act(async () => {
        await restoreGitCheckpoint(root, cp.ref_name);
        onNotice(isKo ? `"${nameOf(cp)}" 시점으로 되돌림` : `Restored "${nameOf(cp)}"`, backedUp);
      }),
    onRestoreFile: (path, cp) =>
      act(async () => {
        await revertGitFile(root, path, cp.ref_name);
        onNotice(isKo ? `"${nameOf(cp)}" 시점으로 되돌림` : `Restored from "${nameOf(cp)}"`, `${path} · ${backedUp}`);
      }),
  };
  const views: [View, string][] = [
    ["graph", isKo ? "그래프" : "Graph"],
    ["list", isKo ? "목록" : "List"],
    ["checkpoints", isKo ? "체크포인트" : "Checkpoints"],
  ];

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const cp = await createGitCheckpoint(root, label.trim() || undefined);
            setLabel("");
            onSaved(cp);
          });
        }}
        className="p-2.5 flex items-center gap-1.5"
      >
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          aria-label={isKo ? "체크포인트 메모" : "Checkpoint note"}
          placeholder={isKo ? "지금 상태 저장 (메모는 선택)" : "Save the current state (note optional)"}
          className="flex-1 min-w-0 h-7 px-2.5 rounded-lg bg-zinc-950 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={busy}
          className="h-7 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-xs text-zinc-100 shrink-0 transition"
        >
          {isKo ? "저장" : "Save"}
        </button>
      </form>

      <div className="px-2.5 pt-2 flex items-center justify-between gap-2">
        <div className="reynr-segment" role="group" aria-label={isKo ? "보기" : "Show"}>
          {views.map(([id, name]) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => show(id)}>
              {name}
            </button>
          ))}
        </div>
      </div>

      {gitActions.bar}
      {gitActions.dialog}

      {error && (
        <p className="mx-2.5 mt-2 px-2.5 py-2 rounded-lg bg-rose-950/50 text-xs text-rose-300 leading-relaxed">{error}</p>
      )}

      {untold.slice(-1).map((u) => (
        <div key={u.refName} className="mt-2">
          <UndoneNote lang={lang} undone={u} onWritten={() => onWritten(u.sessionId)} />
        </div>
      ))}

      {view === "graph" ? (
        graph && (
          <HistoryGraph
            key={root}
            {...record}
            graph={graph}
            focus={focus}
            onMissing={() => entries?.some((e) => e.ref_name === focus?.refName) && setView("list")}
            onMore={() => setLimit((n) => n + MORE_COMMITS)}
            onCommit={onCommit}
            menu={gitActions.menu}
          />
        )
      ) : (
        <CheckpointList key={root} {...record} checkpoints={shown} focus={focus} onChanged={load} onError={setError} />
      )}
    </div>
  );
}
