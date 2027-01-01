import { useEffect, useState, type ReactNode } from "react";
import { writeMessage } from "./Composer";
import { LineIcon } from "./Icons";
import { openMenu, openMenuBelow, type MenuEntry } from "../lib/contextMenu";
import {
  blockedBy,
  choicesFor,
  doingName,
  doneText,
  previewGitAction,
  runGitAction,
  solveMessage,
  undoGitAction,
  updateBranch,
  type Apart,
  type Choice,
  type GitAction,
  type GitPreview,
  type GitUndo,
} from "../lib/gitActions";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import type { GitGraph, GraphCommit } from "../lib/tauri";
import { useDialog } from "../lib/useDialog";

type Asked = Extract<Choice, { does: "name" | "ask" }> | Apart;

export interface CommitMenu {
  onContextMenu: (e: React.MouseEvent<HTMLElement>, commit: GraphCommit) => void;
  onButton: (button: HTMLElement, commit: GraphCommit) => void;
}

/** Running what was chosen, and what is known of it: what has to be asked first, and what was done last. */
export function useGitRun({ lang, root, act, onStopped }: { lang: UiLanguage; root: string; act: (run: () => Promise<void>) => Promise<void>; onStopped?: () => void }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [last, setLast] = useState<{ text: string; undo: GitUndo | null } | null>(null);
  useEffect(() => {
    setAsked(null);
    setLast(null);
  }, [root]);

  const run = (action: GitAction, of = "") => {
    setLast(null);
    return act(async () => {
      const result = await runGitAction(root, action);
      // Git stopped: the line about that says what to do.
      if (!result.doing) setLast({ text: doneText(lang, action, of), undo: result.undo });
      else onStopped?.();
    });
  };
  const update = () => {
    setLast(null);
    return act(async () => {
      const got = await updateBranch(root);
      if (got.how === "apart") setAsked({ does: "apart", label: tr(lang, "양쪽에 새 커밋이 있습니다", "Both sides have new commits"), upstream: got.upstream });
      else setLast({ text: got.how === "none" ? tr(lang, "새 커밋이 없습니다", "There are no new commits") : doneText(lang, { kind: "pull" }, ""), undo: got.undo });
    });
  };
  const takeBack = () => {
    const undo = last?.undo;
    if (!undo) return Promise.resolve();
    return act(async () => {
      await undoGitAction(root, undo);
      setLast({ text: tr(lang, "취소했습니다", "Undone"), undo: null });
    });
  };
  const answer = (action: GitAction) => {
    const of = asked?.does === "ask" ? asked.of : asked?.does === "apart" ? asked.upstream : "";
    setAsked(null);
    void run(action, of);
  };
  return { asked, setAsked, last, setLast, run, update, takeBack, answer };
}

/** Branches, merging and the like, from the graph: the line above it, its menu, and what they ask. */
export function useGitActions({
  lang,
  root,
  graph,
  busy,
  agentBusy,
  act,
  agent,
  onWritten,
  onOpenNow,
  changed,
  onCommit,
}: {
  lang: UiLanguage;
  root: string;
  graph: GitGraph | null;
  busy: boolean;
  /** Something is changing this folder. */
  agentBusy: boolean;
  /** Runs it, shows what went wrong, and reads everything again. */
  act: (run: () => Promise<void>) => Promise<void>;
  /** Who can be asked to solve a conflict. */
  agent: string | null;
  onWritten: (sessionId: string) => void;
  onOpenNow: (path: string) => void;
  /** How many files are not committed. */
  changed: number;
  onCommit: () => void;
}): { menu: CommitMenu; bar: ReactNode; dialog: ReactNode } {
  const { asked, setAsked, last, setLast, run, update, takeBack, answer } = useGitRun({ lang, root, act });
  const doing = graph?.doing ?? null;
  const still = agentBusy || busy;
  const wait = tr(lang, "에이전트가 이 폴더에서 일하거나 대답을 기다리고 있습니다. 끝난 뒤에 할 수 있습니다.", "An agent is working in this folder or waits for your answer. You can do this when it is done.");
  const unfinished = tr(lang, "충돌로 멈춘 작업이 있습니다. 먼저 마무리하거나 그만둬 주세요.", "Something stopped at conflicts. Finish it or give it up first.");
  /** Why nothing can be started now. */
  const why = agentBusy ? wait : doing ? unfinished : null;

  const entries = (commit: GraphCommit): MenuEntry[] => {
    if (!graph) return [];
    // A row that asks first says there why it has to wait. A menu stays as it was opened, so what only
    // takes a moment, such as reading the graph again, turns nothing off.
    return choicesFor(graph, commit, lang).flatMap((group) => [
      "line" as const,
      ...group.map((c) => ({ label: c.does === "run" ? c.label : `${c.label}…`, disabled: c.does === "run" && !!why, onSelect: () => void (c.does === "run" ? run(c.action) : setAsked(c)) })),
    ]);
  };
  const menu: CommitMenu = {
    onContextMenu: (e, commit) => openMenu(e, entries(commit)),
    onButton: (button, commit) => openMenuBelow(button, entries(commit)),
  };

  const sync = graph?.sync;
  const branch = graph?.folders.find((f) => f.root === graph.root)?.branch;
  const nothingToPush = !!sync?.upstream && sync.ahead === 0;
  const bar = graph && (
    <div className="px-2.5 pt-2 space-y-2">
      <div className="flex items-center gap-1.5 text-xs" data-git-bar>
        <LineIcon name="branch" className="w-3.5 h-3.5 text-zinc-500" />
        <span title={branch ?? undefined} className="flex-1 min-w-0 truncate text-zinc-200">
          {branch ?? tr(lang, "브랜치 없음", "No branch")}
        </span>
        {sync?.remote && (
          <button
            type="button"
            disabled={still || !!doing}
            // Without a branch to follow there is only to look what the remote has.
            onClick={() => void (sync.upstream ? update() : run({ kind: "fetch" }))}
            title={why ?? tr(lang, "원격의 새 커밋을 확인하고 받습니다", "Looks for new commits on the remote and pulls them")}
            className="reynr-btn-soft reynr-btn-small"
          >
            {tr(lang, "업데이트", "Update")}
            {sync.behind > 0 && ` ${sync.behind}`}
          </button>
        )}
        <button type="button" disabled={changed === 0} onClick={onCommit} title={changed === 0 ? tr(lang, "바뀐 파일이 없습니다", "No file has changed") : undefined} className="reynr-btn-soft reynr-btn-small">
          {tr(lang, "커밋", "Commit")}
          {changed > 0 && ` ${changed}`}
        </button>
        {sync?.remote && branch && (
          <button type="button" disabled={busy || !!doing || nothingToPush} onClick={() => void run({ kind: "push" })} className="reynr-btn-soft reynr-btn-small">
            {tr(lang, "푸시", "Push")}
            {sync.ahead > 0 && ` ${sync.ahead}`}
          </button>
        )}
      </div>

      {sync?.remote && branch && !doing && nothingToPush && (
        <p className="text-right text-xs text-zinc-500" data-push-note>
          {changed > 0 ? tr(lang, "푸시하려면 먼저 커밋해 주세요.", "Commit first, then push.") : tr(lang, "푸시할 커밋이 없습니다.", "There is no commit to push.")}
        </p>
      )}

      {doing && (
        <section aria-label={tr(lang, "충돌", "Conflicts")} className="p-2.5 rounded-lg bg-zinc-800/50 text-xs space-y-2">
          <p className="flex items-start gap-1.5 text-zinc-100">
            <LineIcon name="warning" className="mt-0.5 w-3.5 h-3.5 text-amber-300" />
            {doing.unsolved.length > 0
              ? tr(lang, `${doingName(lang, doing)} 중에 멈췄습니다. 양쪽에서 고친 파일 ${doing.unsolved.length}개를 정리해 주세요.`, `${doingName(lang, doing)} stopped. ${doing.unsolved.length} file(s) changed on both sides need solving.`)
              : tr(lang, "충돌 표시가 모두 없어졌습니다. 파일을 확인하고 마무리해 주세요.", "No conflict marks are left. Check the files, then finish.")}
          </p>
          <ul className="max-h-40 overflow-y-auto">
            {doing.conflicts.map((path) => (
              <li key={path}>
                <button type="button" onClick={() => onOpenNow(path)} title={path} className="w-full px-1.5 py-1 rounded-md flex items-center gap-1.5 text-left hover:bg-zinc-800 transition">
                  <LineIcon name={doing.unsolved.includes(path) ? "warning" : "check"} className={`w-3 h-3 ${doing.unsolved.includes(path) ? "text-amber-300" : "text-emerald-400"}`} />
                  <span className="min-w-0 truncate font-mono text-zinc-300">{path}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap justify-end gap-1.5">
            <button type="button" disabled={still} onClick={() => void run({ kind: "abort" })} className="reynr-btn reynr-btn-small">
              {tr(lang, "그만두기", "Give up")}
            </button>
            {agent && doing.unsolved.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  writeMessage(agent, solveMessage(lang, doing));
                  onWritten(agent);
                }}
                title={tr(lang, "입력칸에 써 넣습니다. 보내기 전에 고칠 수 있습니다.", "Writes it in the message box. You can change it before sending.")}
                className="reynr-btn-soft reynr-btn-small"
              >
                {tr(lang, "AI에게 맡기기", "Ask the agent")}
              </button>
            )}
            <button type="button" disabled={still || doing.unsolved.length > 0} onClick={() => void run({ kind: "continue" })} title={agentBusy ? wait : undefined} className="reynr-btn-primary reynr-btn-small">
              {tr(lang, "마무리", "Finish")}
            </button>
          </div>
        </section>
      )}

      {last && (
        <div role="status" className="pl-2.5 pr-1 py-1 rounded-lg bg-zinc-800/50 flex items-center gap-1.5 text-xs text-zinc-300">
          <span className="flex-1 min-w-0 truncate" title={last.text}>{last.text}</span>
          {last.undo && (
            <button
              type="button"
              disabled={still}
              title={agentBusy ? wait : undefined}
              onClick={() => void takeBack()}
              className="reynr-btn-soft reynr-btn-small"
            >
              {tr(lang, "취소", "Undo")}
            </button>
          )}
          <button type="button" onClick={() => setLast(null)} aria-label={tr(lang, "닫기", "Close")} className="reynr-icon-btn">
            <LineIcon name="close" />
          </button>
        </div>
      )}
    </div>
  );

  const dialog = asked && (
    <GitAsk key={asked.label} lang={lang} root={root} asked={asked} why={why} onClose={() => setAsked(null)} onRun={answer} />
  );
  return { menu, bar, dialog };
}

interface AskProps<T> {
  lang: UiLanguage;
  root: string;
  asked: T;
  why: string | null;
  onClose: () => void;
  onRun: (action: GitAction) => void;
}

export function GitAsk({ asked, ...rest }: AskProps<Asked>) {
  return asked.does === "apart" ? <AskApart {...rest} asked={asked} /> : <Ask {...rest} asked={asked} />;
}

/** What to do when neither side has everything. */
function AskApart({ lang, root, asked, why, onClose, onRun }: AskProps<Apart>) {
  const overlay = useDialog(true, onClose);
  const target = `refs/remotes/${asked.upstream}`;
  const [seen, setSeen] = useState<{ merge: GitPreview; rebase: GitPreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let left = false;
    Promise.all([previewGitAction(root, { kind: "merge", target }), previewGitAction(root, { kind: "rebase", target })]).then(
      ([merge, rebase]) => !left && setSeen({ merge, rebase }),
      (e) => !left && setError(String(e))
    );
    return () => void (left = true);
  }, [root, target]);
  const no = (kind: "merge" | "rebase") => why ?? (seen ? blockedBy({ kind, target }, seen[kind], lang) : null);
  const conflicts = seen?.merge.conflicts ?? [];
  return (
    <div ref={overlay} className="reynr-overlay fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="git-apart-title" className="reynr-dialog w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h2 id="git-apart-title">{asked.label}</h2>
        <p className="text-xs text-zinc-400 leading-relaxed">
          {tr(lang, `${asked.upstream} 브랜치에도, 이 컴퓨터에도 서로 없는 커밋이 있습니다. 어떻게 합칠지 골라 주세요. 먼저 체크포인트를 저장하고, 끝난 뒤 바로 취소할 수 있습니다.`, `Both ${asked.upstream} and this computer have commits that the other does not. Choose how to join them. A checkpoint is saved first, and you can undo it right after.`)}
        </p>
        {error ? (
          <p className="text-xs text-rose-300 leading-relaxed">{error}</p>
        ) : !seen ? (
          <p className="text-xs text-zinc-500">{tr(lang, "무엇이 바뀌는지 확인하는 중…", "Looking at what will change…")}</p>
        ) : (
          <>
            {conflicts.length > 0 && (
              <p className="text-xs text-amber-300 leading-relaxed">
                {tr(lang, `양쪽에서 같은 곳을 고친 파일이 ${conflicts.length}개 있습니다: `, `${conflicts.length} file(s) were changed in the same place on both sides: `)}
                <span className="font-mono break-all">{conflicts.slice(0, 5).join(", ")}{conflicts.length > 5 ? "…" : ""}</span>
              </p>
            )}
            <div className="space-y-1.5">
              {([
                ["merge", tr(lang, "병합", "Merge"), tr(lang, "양쪽 커밋을 그대로 두고, 합치는 커밋을 하나 더합니다. 잘 모르겠으면 이쪽을 고르세요.", "Keeps the commits of both sides and adds one that joins them. Choose this if you are not sure.")],
                ["rebase", "Rebase", tr(lang, "내 커밋을 원격의 새 커밋 뒤로 옮깁니다. 기록이 한 줄로 남습니다.", "Moves your commits after the new ones of the remote. The history stays in one line.")],
              ] as const).map(([kind, name, what]) => (
                <button
                  key={kind}
                  type="button"
                  autoFocus={kind === "merge"}
                  disabled={!!no(kind)}
                  onClick={() => onRun({ kind, target })}
                  className="w-full px-3 py-2.5 rounded-lg bg-zinc-800/60 hover:bg-zinc-800 disabled:opacity-60 text-left outline-none focus-visible:ring-1 focus-visible:ring-blue-500 transition"
                >
                  <span className="block text-[13px] font-medium text-zinc-100">{name}</span>
                  <span className={`block mt-0.5 text-xs leading-relaxed ${no(kind) ? "text-amber-300" : "text-zinc-400"}`}>{no(kind) ?? what}</span>
                </button>
              ))}
            </div>
          </>
        )}
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="reynr-btn">{tr(lang, "닫기", "Close")}</button>
        </div>
      </div>
    </div>
  );
}

function Ask({ lang, root, asked, why, onClose, onRun }: AskProps<Exclude<Asked, Apart>>) {
  const overlay = useDialog(true, onClose);
  const old = asked.does === "name" && "rename" in asked.from ? asked.from.rename : "";
  const [name, setName] = useState(old);
  const [move, setMove] = useState(true);
  const [seen, setSeen] = useState<GitPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (asked.does !== "ask") return;
    let left = false;
    previewGitAction(root, asked.action).then((p) => !left && setSeen(p), (e) => !left && setError(String(e)));
    return () => void (left = true);
  }, [root, asked]);

  const typed = name.trim();
  const action: GitAction =
    asked.does === "ask"
      ? asked.action
      : "rename" in asked.from
        ? { kind: "branchRename", name: old, to: typed }
        : { kind: "branchNew", name: typed, at: asked.from.at, switch: move };
  const blocked = why ?? (asked.does === "ask" && seen ? blockedBy(asked.action, seen, lang) : null);
  const ready = !blocked && (asked.does === "ask" ? !!seen : typed !== "" && typed !== old);
  const isDelete = action.kind === "branchDelete";
  const button: Partial<Record<GitAction["kind"], string>> = {
    branchNew: tr(lang, "만들기", "Create"),
    branchRename: tr(lang, "바꾸기", "Rename"),
    branchDelete: tr(lang, "삭제", "Delete"),
    merge: tr(lang, "병합", "Merge"),
    rebase: "Rebase",
    cherryPick: tr(lang, "가져오기", "Cherry-pick"),
    revert: tr(lang, "되돌리기", "Revert"),
  };
  return (
    <div ref={overlay} className="reynr-overlay fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-ask-title"
        className="reynr-dialog w-full max-w-sm p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onRun(action);
        }}
      >
        <h2 id="git-ask-title" className="break-words">{asked.label}</h2>
        {asked.does === "name" ? (
          <>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              aria-label={tr(lang, "브랜치 이름", "Branch name")}
              placeholder={tr(lang, "브랜치 이름", "Branch name")}
              className="w-full h-9 px-3 rounded-lg bg-zinc-950 text-[13px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            {!old && (
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} />
                {tr(lang, "만들고 바로 이동", "Switch to it")}
              </label>
            )}
          </>
        ) : error ? (
          <p className="text-xs text-rose-300 leading-relaxed">{error}</p>
        ) : !seen ? (
          <p className="text-xs text-zinc-500">{tr(lang, "무엇이 바뀌는지 확인하는 중…", "Looking at what will change…")}</p>
        ) : (
          <div className="space-y-2 text-xs text-zinc-400 leading-relaxed">
            <p>
              {isDelete
                ? seen.count === 0
                  ? tr(lang, "이 브랜치의 커밋은 다른 브랜치에도 모두 있습니다.", "All its commits are on other branches too.")
                  : tr(lang, `다른 브랜치에 없는 커밋이 ${seen.count}개 있습니다.`, `${seen.count} commit(s) are on no other branch.`)
                : tr(lang, `커밋 ${seen.count}개, 파일 ${seen.files}개`, `${seen.count} commit(s), ${seen.files} file(s)`)}
            </p>
            {seen.commits.length > 0 && (
              <ul className="px-3 py-2 rounded-lg bg-zinc-950 text-zinc-300">
                {seen.commits.map((title, i) => (
                  <li key={i} className="truncate" title={title}>{title}</li>
                ))}
                {seen.count > seen.commits.length && <li className="text-zinc-500">{tr(lang, `외 ${seen.count - seen.commits.length}개`, `and ${seen.count - seen.commits.length} more`)}</li>}
              </ul>
            )}
            {!blocked && seen.conflicts.length > 0 && (
              <p className="text-amber-300">
                {tr(lang, `양쪽에서 같은 곳을 고친 파일이 ${seen.conflicts.length}개 있습니다. 실행하면 멈추고, 직접 고치거나 AI에게 맡기거나 그만둘 수 있습니다: `, `${seen.conflicts.length} file(s) were changed in the same place on both sides. It will stop there, and you can solve them, ask the agent, or give up: `)}
                <span className="font-mono break-all">{seen.conflicts.slice(0, 5).join(", ")}{seen.conflicts.length > 5 ? "…" : ""}</span>
              </p>
            )}
            {!blocked && <p>{isDelete ? tr(lang, "삭제한 직후에는 취소할 수 있습니다.", "You can undo it right after.") : tr(lang, "먼저 체크포인트를 저장하고, 끝난 뒤 바로 취소할 수 있습니다.", "A checkpoint is saved first, and you can undo it right after.")}</p>}
          </div>
        )}
        {blocked && <p className="text-xs text-amber-300 leading-relaxed">{blocked}</p>}
        <div className="flex items-center justify-end gap-2">
          <button type="button" autoFocus={asked.does === "ask"} onClick={onClose} className="reynr-btn">
            {tr(lang, "닫기", "Close")}
          </button>
          <button type="submit" disabled={!ready} className="reynr-btn-primary">
            {button[action.kind]}
          </button>
        </div>
      </form>
    </div>
  );
}
