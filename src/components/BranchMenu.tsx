import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GitAsk, useGitRun } from "./GitActions";
import { ChevronIcon, LineIcon } from "./Icons";
import { branchChoices, branchNote, lookAtRemote, type Choice } from "../lib/gitActions";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { getGitBranches, type GitBranch, type GitBranches } from "../lib/tauri";
import { useDialog } from "../lib/useDialog";

/** So many of each kind are drawn. The search finds the others. */
const SHOWN = 60;
const DONE_MS = 15_000;
/** On the way to the menu at the side the pointer passes other branches. Only then they wait. */
const PASSING_MS = 120;
const WIDTH = 300;
const SIDE_WIDTH = 230;

export interface BranchMenuProps {
  lang: UiLanguage;
  /** The folder that is looked at, which is a separate one for some tasks. */
  root: string;
  branch: string | null;
  changedCount: number;
  agentBusy: boolean;
  onChanged: () => void;
  onCommit: () => void;
  /** It stopped at conflicts, which are solved in the graph. */
  onConflict: () => void;
}

/** The branch at the top of the window. Pressing it shows everything that can be done with branches. */
export function BranchMenu({ lang, root, branch, changedCount, agentBusy, onChanged, onCommit, onConflict }: BranchMenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<GitBranches | null>(null);
  const [look, setLook] = useState<"looking" | "failed" | null>(null);
  const rootRef = useRef(root);
  rootRef.current = root;

  const load = async () => {
    try {
      const next = await getGitBranches(root);
      if (rootRef.current !== root) return;
      setData(next);
      if (!next.sync.remote) return;
    } catch (err) {
      if (rootRef.current === root) setError(String(err));
      return;
    }
    const looking = lookAtRemote(root);
    if (!looking) return;
    setLook("looking");
    const failed = await looking.then(() => false, () => true);
    if (rootRef.current !== root) return;
    setLook(failed ? "failed" : null);
    if (failed) return;
    const next = await getGitBranches(root).catch(() => null);
    if (next && rootRef.current === root) setData(next);
  };
  const act = async (run: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      if (rootRef.current === root) setError(String(err));
    }
    setBusy(false);
    onChanged();
  };
  const git = useGitRun({ lang, root, act, onStopped: onConflict });
  useEffect(() => {
    setOpen(false);
    setError(null);
    setData(null);
    setLook(null);
  }, [root]);
  const { last, setLast } = git;
  useEffect(() => {
    if (!last) return;
    const timer = window.setTimeout(() => setLast(null), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [last, setLast]);

  const doing = data?.doing ?? null;
  const why = agentBusy
    ? tr(lang, "에이전트가 이 폴더에서 일하거나 대답을 기다리고 있습니다. 끝난 뒤에 할 수 있습니다.", "An agent is working in this folder or waits for your answer. You can do this when it is done.")
    : doing
      ? tr(lang, "충돌로 멈춘 작업이 있습니다. 먼저 마무리하거나 그만둬 주세요.", "Something stopped at conflicts. Finish it or give it up first.")
      : null;
  const at = button.current?.getBoundingClientRect();
  const place = { left: Math.max(8, (at?.left ?? 8) - 8), top: (at?.bottom ?? 36) + 6 };

  return (
    <>
      <button
        ref={button}
        type="button"
        data-branch-button
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setLast(null);
          setError(null);
          void load();
          setOpen(true);
        }}
        title={tr(lang, "브랜치와 Git 작업", "Branches and Git actions")}
        className="h-7 min-w-0 max-w-64 px-2 rounded-lg flex items-center gap-1 text-xs text-zinc-400 hover:bg-raised hover:text-zinc-100 transition"
      >
        <LineIcon name="branch" className="w-3 h-3 shrink-0" />
        <span className="truncate">{branch ?? tr(lang, "브랜치 없음", "No branch")}</span>
        <ChevronIcon open />
      </button>

      {open && (
        <Panel
          lang={lang}
          at={place}
          data={data}
          failed={error}
          look={look}
          why={why}
          stopped={!!doing}
          changedCount={changedCount}
          onClose={() => setOpen(false)}
          onUpdate={() => void git.update()}
          onPush={() => void git.run({ kind: "push" })}
          onCommit={onCommit}
          onConflict={onConflict}
          onChoice={(c) => (c.does === "run" ? void git.run(c.action) : git.setAsked(c))}
        />
      )}
      {!open && (busy || error || last) && (
        <div role={error ? "alert" : "status"} data-branch-result style={place} className="reynr-popover fixed z-50 max-w-sm pl-3 pr-1.5 py-1.5 flex items-start gap-2 text-xs leading-6">
          <span className={`min-w-0 ${error ? "text-rose-300" : "text-zinc-200"}`}>{busy ? tr(lang, "처리 중…", "Working…") : (error ?? last?.text)}</span>
          {!busy && !error && last?.undo && (
            <button type="button" disabled={!!why} title={why ?? undefined} onClick={() => void git.takeBack()} className="reynr-btn reynr-btn-small shrink-0">
              {tr(lang, "취소", "Undo")}
            </button>
          )}
          {!busy && (
            <button
              type="button"
              aria-label={tr(lang, "닫기", "Close")}
              onClick={() => {
                setLast(null);
                setError(null);
              }}
              className="reynr-icon-btn shrink-0"
            >
              <LineIcon name="close" />
            </button>
          )}
        </div>
      )}
      {git.asked && <GitAsk key={git.asked.label} lang={lang} root={root} asked={git.asked} why={why} onClose={() => git.setAsked(null)} onRun={git.answer} />}
    </>
  );
}

interface PanelProps {
  lang: UiLanguage;
  at: { left: number; top: number };
  data: GitBranches | null;
  failed: string | null;
  /** New branches are being looked for on the remote, or could not be. */
  look: "looking" | "failed" | null;
  why: string | null;
  stopped: boolean;
  changedCount: number;
  onClose: () => void;
  onUpdate: () => void;
  onPush: () => void;
  onCommit: () => void;
  onConflict: () => void;
  onChoice: (choice: Choice) => void;
}

function Panel({ lang, at, data, failed, look, why, stopped, changedCount, onClose, onUpdate, onPush, onCommit, onConflict, onChoice }: PanelProps) {
  const overlay = useDialog(true, onClose);
  const list = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<{ branch: GitBranch; top: number } | null>(null);
  useEffect(() => setPicked(null), [query]);
  const pointing = useRef<{ row: Element | null; timer: number }>({ row: null, timer: 0 });
  const pointer = useRef({ x: 0, y: 0 });
  const stopPointing = () => {
    window.clearTimeout(pointing.current.timer);
    pointing.current = { row: null, timer: 0 };
  };
  useEffect(() => stopPointing, []);

  const words = query.trim().toLowerCase();
  const fits = (text: string) => text.toLowerCase().includes(words);
  const current = data?.folders.find((f) => f.root === data.root)?.branch ?? null;
  const groups = useMemo(() => {
    const of = (kind: GitBranch["kind"]) => (data?.branches ?? []).filter((b) => b.kind === kind && b.name.toLowerCase().includes(words));
    // The one in use comes first, the others stay in the order of their last commit.
    return { branch: of("branch").sort((a, b) => Number(b.name === current) - Number(a.name === current)), remote: of("remote") };
  }, [data, words, current]);

  /** The menu closes first, so that what opens next takes the cursor. */
  const then = (run: () => void) => () => {
    onClose();
    window.setTimeout(run);
  };
  const sync = data?.sync;
  const commits = (n: number) => tr(lang, `커밋 ${n}개`, `${n} commit(s)`);
  const todo: { label: string; note?: string; off?: boolean; title?: string; run: () => void }[] = [
    ...(stopped ? [{ label: tr(lang, "충돌 정리하기", "Solve the conflicts"), run: onConflict }] : []),
    {
      label: tr(lang, "업데이트", "Update"),
      note: !data ? undefined : !sync?.upstream ? tr(lang, "이어진 원격 없음", "No remote branch") : sync.behind > 0 ? tr(lang, `새 커밋 ${sync.behind}개`, `${sync.behind} new`) : undefined,
      off: !sync?.upstream || !!why,
      title: tr(lang, "원격의 새 커밋을 확인하고 받습니다", "Looks for new commits on the remote and pulls them"),
      run: onUpdate,
    },
    { label: tr(lang, "커밋…", "Commit…"), note: changedCount > 0 ? tr(lang, `파일 ${changedCount}개`, `${changedCount} file(s)`) : tr(lang, "변경 없음", "No changes"), off: changedCount === 0, run: onCommit },
    {
      label: tr(lang, "푸시", "Push"),
      note: !data ? undefined : !sync?.remote ? tr(lang, "원격 저장소 없음", "No remote") : !sync.upstream ? tr(lang, "처음 올리기", "First push") : sync.ahead > 0 ? commits(sync.ahead) : tr(lang, "올릴 커밋 없음", "Nothing to push"),
      off: !sync?.remote || !current || stopped || (!!sync.upstream && sync.ahead === 0),
      run: onPush,
    },
    {
      label: tr(lang, "새 브랜치…", "New branch…"),
      off: !data?.head,
      run: () => onChoice({ does: "name", label: tr(lang, "새 브랜치 만들기", "New branch"), from: { at: data!.head } }),
    },
  ].filter((x) => fits(x.label));

  const rows = (box: HTMLElement | null) => [...(box?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
  const step = (box: HTMLElement | null, by: number) => {
    const all = rows(box);
    const now = all.indexOf(document.activeElement as HTMLElement);
    if (box === list.current && now === 0 && by < 0) return search.current?.focus();
    all[now < 0 ? (by > 0 ? 0 : all.length - 1) : (now + by + all.length) % all.length]?.focus();
  };
  /** Only when the pointer moves: rows also come under it by typing or scrolling. */
  const point = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") return;
    const right = e.clientX - pointer.current.x, down = Math.abs(e.clientY - pointer.current.y);
    pointer.current = { x: e.clientX, y: e.clientY };
    const row = (e.target as Element).closest<HTMLElement>("button");
    const toTheSide = picked !== null && right > 0 && right * 2 > down;
    // Still on its way: it has not stopped at this one.
    if (!row || (row === pointing.current.row && !(toTheSide && pointing.current.timer))) return;
    stopPointing();
    const open = () => {
      pointing.current.timer = 0;
      const b = data?.branches.find((x) => x.name === row.dataset.branch && x.kind === row.dataset.kind);
      if (b) openSide(b, row, false);
      else setPicked(null);
    };
    pointing.current = { row, timer: toTheSide ? window.setTimeout(open, PASSING_MS) : 0 };
    if (!toTheSide) open();
  };
  const isPicked = (b: GitBranch) => picked?.branch.name === b.name && picked.branch.kind === b.kind;
  const note = picked && data ? branchNote(picked.branch, data, lang) : null;
  const choices = picked && data ? branchChoices(picked.branch, data, lang) : [];
  const sideLeft = at.left + WIDTH + 6 + SIDE_WIDTH + 8 <= window.innerWidth ? at.left + WIDTH + 6 : Math.max(8, window.innerWidth - SIDE_WIDTH - 8);
  const openSide = (b: GitBranch, row: HTMLElement, enter: boolean) => {
    setPicked({ branch: b, top: row.getBoundingClientRect().top - 6 });
    if (enter) requestAnimationFrame(() => rows(side.current)[0]?.focus());
  };
  // It is as high as what can be done, and stays inside the window.
  const sideRows = choices.reduce((n, g) => n + g.length, 0);
  const sideTop = Math.max(8, Math.min(picked?.top ?? 0, window.innerHeight - sideRows * 30 - choices.length * 12 - (note ? 44 : 0) - 16));

  const row = (b: GitBranch): ReactNode => {
    const here = b.kind === "branch" && b.name === current;
    return (
      <button
        key={`${b.kind}${b.name}`}
        type="button"
        role="menuitem"
        data-branch={b.name}
        data-kind={b.kind}
        aria-haspopup="menu"
        aria-expanded={isPicked(b)}
        title={b.name}
        onClick={(e) => {
          stopPointing();
          openSide(b, e.currentTarget, true);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          openSide(b, e.currentTarget, true);
        }}
        className={isPicked(b) ? "bg-zinc-800" : ""}
      >
        <span className="min-w-0 flex items-center gap-2">
          <LineIcon name={here ? "check" : "branch"} className={`w-3.5 h-3.5 shrink-0 ${here ? "text-blue-300" : "text-zinc-500"}`} />
          <span className="min-w-0 truncate">{b.name}</span>
        </span>
        <span className="shrink-0 flex items-center gap-1 text-xs text-zinc-500">
          {here && tr(lang, "지금", "Current")}
          <ChevronIcon open={false} />
        </span>
      </button>
    );
  };
  const group = (title: string, all: GitBranch[]) =>
    all.length > 0 && (
      <>
        <p className="reynr-menu-title font-sans! pt-2!">{title}</p>
        {all.slice(0, SHOWN).map(row)}
        {all.length > SHOWN && <p className="px-2.5 py-1 text-xs text-zinc-500">{tr(lang, `${all.length - SHOWN}개 더 있습니다. 이름으로 찾아 주세요.`, `${all.length - SHOWN} more. Search by name.`)}</p>}
      </>
    );

  return (
    <div ref={overlay} className="reynr-overlay bg-transparent! fixed inset-0 z-[60]" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={list}
        role="menu"
        aria-label={tr(lang, "브랜치와 Git 작업", "Branches and Git actions")}
        style={{ left: Math.min(at.left, window.innerWidth - WIDTH - 8), top: at.top, width: WIDTH, maxHeight: `calc(100vh - ${at.top + 8}px)` }}
        className="reynr-popover reynr-menu"
        onPointerMove={point}
        onPointerLeave={stopPointing}
        onScroll={() => {
          stopPointing();
          setPicked(null);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setPicked(null);
            step(list.current, e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && e.target === search.current) {
            e.preventDefault();
            if (words) rows(list.current)[0]?.click();
          } else if (e.target !== search.current && e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) search.current?.focus();
        }}
      >
        <input
          ref={search}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          aria-label={tr(lang, "브랜치나 할 일 찾기", "Find a branch or an action")}
          placeholder={tr(lang, "브랜치나 할 일 찾기", "Find a branch or an action")}
          className="w-full h-8 mb-1 px-2.5 rounded-lg bg-zinc-950 text-xs text-zinc-100 placeholder:text-zinc-500 outline-none focus:ring-1 focus:ring-blue-500"
        />
        {todo.map((x) => (
          <button key={x.label} type="button" role="menuitem" disabled={x.off} title={x.off && why ? why : x.title} onClick={then(x.run)}>
            <span>{x.label}</span>
            {x.note && <span className="shrink-0 text-xs text-zinc-500">{x.note}</span>}
          </button>
        ))}
        {why && <p className="px-2.5 py-1 text-xs text-amber-300 leading-relaxed">{why}</p>}
        {todo.length > 0 && groups.branch.length + groups.remote.length > 0 && <div role="separator" className="reynr-menu-line" />}
        {failed && <p role="alert" className="px-2.5 py-1.5 text-xs text-rose-300 leading-relaxed">{failed}</p>}
        {!data ? (
          !failed && <p className="px-2.5 py-1.5 text-xs text-zinc-500">{tr(lang, "브랜치를 읽는 중…", "Reading the branches…")}</p>
        ) : (
          <>
            {group(tr(lang, "내 브랜치", "Local branches"), groups.branch)}
            {group(tr(lang, "원격 브랜치", "Remote branches"), groups.remote)}
            {look && !words && (
              <p data-branch-look className="px-2.5 py-1 text-xs text-zinc-500">
                {look === "looking" ? tr(lang, "원격의 새 브랜치를 확인하는 중…", "Looking for new branches on the remote…") : tr(lang, "원격을 확인하지 못했습니다. 업데이트를 누르면 이유가 나옵니다.", "The remote could not be reached. Update says why.")}
              </p>
            )}
            {words && todo.length + groups.branch.length + groups.remote.length === 0 && <p className="px-2.5 py-1.5 text-xs text-zinc-500">{tr(lang, "찾은 것이 없습니다", "Nothing found")}</p>}
          </>
        )}
      </div>
      {picked && (
        <div
          ref={side}
          role="menu"
          aria-label={picked.branch.name}
          data-branch-side
          style={{ left: sideLeft, top: sideTop, width: SIDE_WIDTH, minWidth: 0 }}
          className="reynr-popover reynr-menu animate-none!"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              step(side.current, e.key === "ArrowDown" ? 1 : -1);
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              list.current?.querySelector<HTMLElement>(`[data-branch="${CSS.escape(picked.branch.name)}"][aria-expanded="true"]`)?.focus();
              setPicked(null);
            }
          }}
        >
          {note && <p className="px-2.5 py-1 text-xs text-zinc-500 leading-relaxed">{note}</p>}
          {choices.map((g, i) => (
            <div key={i} role="group">
              {i > 0 && <div role="separator" className="reynr-menu-line" />}
              {g.map((c) => (
                <button key={c.label} type="button" role="menuitem" disabled={c.does === "run" && !!why} title={c.does === "run" && why ? why : c.label} onClick={then(() => onChoice(c))}>
                  <span>{c.does === "run" ? (c.short ?? c.label) : `${c.short ?? c.label}…`}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
