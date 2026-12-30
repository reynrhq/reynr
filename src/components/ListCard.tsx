import { useEffect, useRef, useState, type ReactNode } from "react";
import { LineIcon } from "./Icons";
import { markItem, PAGE, pageOf, setScale, switches, takeItem, trustedFolder, turnPage, writeField, type CliList, type ListKey } from "../lib/cliList";
import { closeList } from "../lib/commandNotes";
import { tr } from "../lib/i18n";
import type { ListAction } from "../lib/listHints";
import type { UiLanguage } from "../lib/settings";
import { writeSession } from "../lib/tauri";
import { arrowKey, listIsOpen, terminalText, type ReplyCli } from "../lib/terminalText";
import { useChoiceKeys } from "../lib/useChoiceKeys";
import { isStartQuestion } from "../lib/useCliList";

/** A press this soon after the list appeared was meant for what was there before. */
const SETTLE_MS = 400;

const TITLES: Record<string, string> = {
  "Select model": "모델 고르기",
  "Select Model and Effort": "모델 고르기",
  "New models": "모델 고르기",
  Models: "모델 고르기",
  Settings: "상태",
  Memory: "기억",
  "Configure Terminal Title": "터미널 제목",
  "Experimental features": "실험 기능",
  "Session Limits": "사용 한도",
  "Keyboard Shortcuts": "단축키",
  Effort: "생각 깊이",
  "Resume session": "이어서 할 대화",
  "Resume a previous session": "이어서 할 대화",
  "Resume Session (current folder)": "이어서 할 대화",
  "Resume Session (all projects)": "이어서 할 대화",
  "Configure Status Line": "상태 줄에 보여 줄 것",
  "Chronicle — pick a subcommand": "작업 기록에서 할 일",
  "Working directory · resume": "어느 폴더에서 이어 할까요?",
  Theme: "테마",
  "Select Syntax Theme": "코드 색 테마",
  "Select a Color Mode": "테마",
  Rewind: "되돌아갈 곳",
  "Rewind to a previous point": "되돌아갈 곳",
  "Update Model Permissions": "권한",
  "Select Permission Mode": "권한",
  "Rename thread": "대화 이름",
  "Export conversation": "대화 내보내기",
  "Add directory to workspace": "폴더 추가",
  "Move to directory": "폴더 옮기기",
  "Auto-compact window": "자동으로 줄이는 때",
  "Select a review preset": "무엇을 검토할까요?",
  "Review Mode": "무엇을 검토할까요?",
};
const STEPS: Record<string, string> = { low: "낮음", medium: "보통", high: "높음", xhigh: "더 높음", max: "최대" };

/** The list or page a CLI opened after a command, or the question before it starts, to be used here. */
export function ListCard({
  lang,
  sessionId,
  cli,
  list,
  read,
  command,
  onShowTerminal,
  onDone,
}: {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  list: CliList;
  read: () => CliList | null;
  command: string | null;
  onShowTerminal: () => void;
  /** The keyboard goes back to the message box. */
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [words, setWords] = useState("");
  const shownAt = useRef(0);
  const cardRef = useRef<HTMLElement | null>(null);
  const start = isStartQuestion(list);
  useEffect(() => {
    shownAt.current = Date.now();
    setFailed(false);
    setWords("");
  }, [list.title, list.kind]);

  // Nine are shown at a time, as many as have a number key. The terminal can show more or fewer.
  const labels = (l: CliList | null) => l?.items.map((i) => i.label).join("\n") ?? "";
  const [page, setPage] = useState<{ labels: string; start: number; mark: number } | null>(null);
  /** What was there while a page is turned, so that the steps to it are not seen. */
  const [held, setHeld] = useState<{ list: CliList; start: number } | null>(null);
  const placed = page?.labels === labels(list) ? page : null;
  const view = held?.list ?? list;
  const start9 = held?.start ?? placed?.start ?? pageOf(list);
  // Copilot does not say where its list ends, so an end is where going on shows nothing new. It opens at the top.
  const [ends, setEnds] = useState({ up: cli === "copilot" && list.current === 0 ? labels(list) : null, down: null as string | null });
  const goesOn = (direction: "up" | "down") =>
    list.kind !== "list"
      ? direction === "up" ? list.above : list.below
      : (direction === "up" ? start9 > 0 : start9 + PAGE < view.items.length) || ((direction === "up" ? view.above : view.below) && ends[direction] !== labels(view));
  const listRef = useRef(list);
  listRef.current = list;
  const showMore = (direction: "up" | "down") => async () => {
    setHeld({ list, start: start9 });
    try {
      const next = await turnPage(list, start9, direction, terminal);
      if (!next) return false;
      const mark = direction === "down" ? next.start : Math.min(next.start + PAGE, next.list.items.length) - 1;
      // Where a button saves what is marked, that has to be one that can be seen.
      if (marks && !(await markItem(next.list, mark, terminal))) return false;
      if (next.end) setEnds((now) => ({ ...now, [direction]: labels(next.list) }));
      setPage({ labels: labels(next.list), start: next.start, mark });
      // The card gets what the terminal shows a moment later.
      for (let i = 0; i < 20 && labels(listRef.current) !== labels(next.list); i++) await new Promise((r) => setTimeout(r, 50));
      return true;
    } finally {
      setHeld(null);
    }
  };

  const terminal = {
    read,
    press: (key: ListKey) =>
      writeSession(
        sessionId,
        key === "up" || key === "down"
          ? arrowKey(sessionId, key)
          : key === "left" || key === "right"
            ? arrowKey(sessionId, "up").replace("A", key === "right" ? "C" : "D")
            : { enter: "\r", space: " ", session: "s", clear: "\x15", pageUp: "\x1b[5~", pageDown: "\x1b[6~" }[key]
      ),
    type: (text: string) => writeSession(sessionId, text),
  };
  const act = async (what: () => Promise<boolean>, ends: boolean) => {
    if (busy || Date.now() - shownAt.current < SETTLE_MS) return;
    setBusy(true);
    setFailed(false);
    const done = await what().catch(() => false);
    setFailed(!done);
    // The terminal changes a moment after the key.
    await new Promise((r) => setTimeout(r, done && ends ? 700 : 100));
    setBusy(false);
    // Another list can follow, such as how much to think.
    if (done && ends && (start || !read())) onDone();
    else if (!start && document.activeElement === document.body) cardRef.current?.focus({ preventScroll: true });
  };
  const press = (key: ListKey) => async () => {
    await terminal.press(key);
    return true;
  };
  const offer = (a: ListAction) =>
    void act(async () => {
      // Another page may have come meanwhile, where the key does something else.
      if (!read()?.actions.some((now) => now.id === a.id && now.press === a.press)) return false;
      await (a.press === "left" || a.press === "right" ? terminal.press(a.press as ListKey) : writeSession(sessionId, a.press));
      return true;
    }, false);
  const offers = useRef({ list, offer });
  offers.current = { list, offer };
  const close = () => {
    closeList(sessionId);
    onDone();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (start) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && cardRef.current?.contains(e.target as Node) && !(e.target instanceof HTMLInputElement)) {
        const action = offers.current.list.actions.find((a) => a.ctrl && e.code === `Key${a.ctrl.toUpperCase()}`);
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        offers.current.offer(action);
        return;
      }
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      if (!cardRef.current?.closest("[data-chat]")?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [start]);

  // Where the choice is saved by a button, a press on it only marks it.
  const marks = list.keys.session || list.adjust !== null;
  const order = view.items.map((_, i) => i).slice(start9, start9 + PAGE);
  // The answer that goes on comes first.
  if (start) order.sort((a, b) => Number(/^Yes\b|^Trust\b/.test(list.items[b].label)) - Number(/^Yes\b|^Trust\b/.test(list.items[a].label)));
  const choose = (i: number) => act(() => (marks ? markItem(list, i, terminal) : takeItem(list, i, terminal)), !marks && !switches(list, i));
  const saves = marks || list.scale !== null || list.keys.save;
  const save = () => act(cli === "omp" && list.kind === "scale" ? assign : press("enter"), true);
  const keyboard = useChoiceKeys({
    card: cardRef,
    items: order.map((id, shown) => ({ id, number: view.items[id].checked === null ? shown + 1 : null })),
    from: placed?.mark ?? list.current,
    same: `${list.kind}\n${list.title}\n${start9}\n${labels(view)}`,
    asks: start,
    // As in the terminal, Enter on a choice also saves it where there is a button for that.
    onEnter: (i) =>
      void (i < 0
        ? saves && save()
        : marks
          ? act(async () => (await markItem(list, i, terminal)) && (await press("enter")()), true)
          : list.keys.save && list.keys.space
            ? save()
            : choose(i)),
    onSpace: list.keys.space ? (i) => void choose(i) : undefined,
    onSide: list.scale
      ? (by) => {
          const next = list.scale!.current + by;
          if (list.scale!.steps[next] !== undefined) void act(() => setScale(list, next, terminal), false);
        }
      : list.adjust
        ? (by) => void act(press(by > 0 ? "right" : "left"), false)
        : undefined,
    onPast: (by) => {
      const direction = by > 0 ? "down" : "up";
      if (goesOn(direction)) void act(showMore(direction), false);
    },
    onLeave: onDone,
  });
  const folder = start ? trustedFolder(list) : null;
  const trust = folder !== null;
  const label = (i: number): string => {
    const text = view.items[i].label;
    if (!trust || lang !== "ko") return text;
    if (cli === "copilot") return /remember/.test(text) ? "네, 앞으로도 믿습니다" : /^Yes\b/.test(text) ? "네, 이번에만 믿습니다" : "아니요";
    return /^Yes\b|^Trust\b/.test(text) ? "네, 믿는 폴더입니다" : /exit/i.test(text) ? "아니요, 끝내기" : "아니요, 돌아가기";
  };
  // The last step of the models of omp.
  const roleOf = cli === "omp" && list.kind === "scale" ? list.title : null;
  const title = roleOf !== null
    ? tr(lang, "모델의 역할", "Role of the model")
    : trust
    ? tr(lang, "이 폴더의 파일을 믿고 시작할까요?", "Trust the files in this folder and start?")
    : start
      ? tr(lang, "자동 모드를 기본 권한 모드로 쓸까요?", list.title)
      : lang === "ko"
        ? (/^Select Reasoning Level\b/.test(list.title) ? "생각 깊이" : (TITLES[list.title] ?? list.title))
        : list.title;
  const about = roleOf !== null
    ? tr(lang, `${roleOf}을(를) 어디에 쓸지 고르세요.`, `Choose what ${roleOf} is used for.`)
    : trust && cli === "copilot"
    ? tr(
        lang,
        "Copilot이 이 폴더의 파일을 읽고, 허락을 받아 고치거나 실행합니다. 직접 만들었거나 아는 폴더일 때만 고르세요.",
        "Copilot will be able to read the files in this folder, and to edit and run them with your permission. Only choose this for a folder you made or know."
      )
    : trust
    ? tr(
        lang,
        `${cli === "codex" ? "Codex" : "Claude Code"}가 이 폴더의 파일을 읽고, 고치고, 실행할 수 있게 됩니다. 직접 만들었거나 아는 폴더일 때만 고르세요.`,
        `${cli === "codex" ? "Codex" : "Claude Code"} will be able to read, edit and run the files in this folder. Only choose this for a folder you made or know.`
      )
    : list.about;
  // omp goes back to its models after this, where nothing is left to do.
  async function assign() {
    // Enter on a role that this model already has would take it away.
    const now = read()?.scale;
    if (!now?.set) return false;
    await (now.set[now.current] ? writeSession(sessionId, "\x1b") : terminal.press("enter"));
    // A model that thinks is asked about that next, with what is usual for it already set. One Esc is not
    // always enough to leave from there.
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? 700 : 400));
      if (!listIsOpen(terminalText(sessionId))) return true;
      closeList(sessionId);
    }
    return !listIsOpen(terminalText(sessionId));
  }
  const more = (direction: "up" | "down"): ReactNode =>
    goesOn(direction) && (
      <button type="button" disabled={busy} onClick={() => void act(list.kind === "read" ? press(direction === "up" ? "pageUp" : "pageDown") : showMore(direction), false)} className="reynr-btn reynr-btn-small w-full text-zinc-400!">
        {direction === "up" ? tr(lang, "위로 더 보기", "Show those above") : tr(lang, "아래로 더 보기", "Show more")}
      </button>
    );

  return (
    <div className="min-h-0 shrink px-7 pt-2 flex flex-col">
      <section ref={cardRef} aria-label={title} data-list-card {...keyboard.props} className="outline-none focus-visible:ring-1 focus-visible:ring-blue-500 w-full max-w-[720px] mx-auto p-1.5 rounded-2xl bg-zinc-800 overflow-y-auto">
        <header className="pl-2.5 pr-1 pt-1 pb-2 flex items-center gap-1.5 text-[13px]">
          <span className="flex-1 min-w-0 break-words font-medium text-zinc-100">
            {title}
            {command && !start && <span className="font-normal text-zinc-400"> {command}</span>}
          </span>
          <button type="button" onClick={onShowTerminal} className="reynr-btn reynr-btn-small shrink-0 text-zinc-400!">
            {tr(lang, "터미널에서 보기", "Open the terminal")}
          </button>
          {!start && (
            <button type="button" onClick={close} className="reynr-btn reynr-btn-small shrink-0 text-zinc-400!">
              {list.keys.escSaves ? tr(lang, "저장하고 닫기 (Esc)", "Save and close (Esc)") : tr(lang, "닫기 (Esc)", "Close (Esc)")}
            </button>
          )}
        </header>
        {trust && <pre className="mx-1 mb-1.5 px-3 py-2 rounded-[10px] bg-zinc-950 font-mono text-xs text-zinc-200 whitespace-pre-wrap break-all">{folder}</pre>}
        {list.kind === "read" && more("up")}
        {about &&
          (list.kind === "read" ? (
            <pre tabIndex={0} className="mx-1 mb-1 px-3 py-2 max-h-80 overflow-auto rounded-[10px] bg-zinc-950 font-mono text-xs leading-relaxed text-zinc-200">
              {about}
            </pre>
          ) : (
            <p className="px-2.5 pb-1.5 max-h-32 overflow-y-auto text-xs leading-5 text-zinc-400 whitespace-pre-line break-words">{about}</p>
          ))}
        {list.kind === "list" && more("up")}
        {order.length > 0 && (
          <ul>
            {order.map((i, shown) => {
              const item = view.items[i];
              const on = item.checked ?? (marks && i === list.current);
              return (
                <li key={i}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={item.checked ?? (marks ? i === list.current : undefined)}
                    data-choice={i}
                    // The keyboard stays with the card.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void choose(i)}
                    className={`w-full min-h-9 px-2.5 py-1.5 rounded-[10px] flex items-start gap-2.5 text-left text-[13px] leading-6 text-zinc-200 hover:bg-zinc-700 hover:text-zinc-50 transition ${keyboard.marked === i ? "bg-zinc-700 text-zinc-50" : ""}`}
                  >
                    <span className={`shrink-0 w-6 h-6 rounded-md text-xs tabular-nums flex items-center justify-center ${on ? "bg-blue-500 text-zinc-950" : "bg-zinc-900 text-zinc-400"}`}>
                      {on ? <LineIcon name="check" className="w-3.5 h-3.5" /> : item.checked === null ? shown + 1 : null}
                    </span>
                    <span className="min-w-0 flex-1 break-words">
                      {label(i)}
                      {item.note && <span className="block text-xs leading-5 text-zinc-400">{item.note}</span>}
                    </span>
                    {item.used && <span className="shrink-0 text-xs leading-6 text-zinc-400">{tr(lang, "사용 중", "In use")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {more("down")}
        {list.scale && (
          <div role="group" aria-label={title} className="mx-1 my-1 p-1 rounded-[10px] bg-zinc-900 flex flex-wrap gap-1">
            {list.scale.steps.map((name, i) => (
              <button
                key={name}
                type="button"
                disabled={busy}
                aria-pressed={i === list.scale!.current}
                onClick={() => void act(() => setScale(list, i, terminal), false)}
                className={`flex-1 min-w-12 h-8 rounded-md text-[13px] transition ${i === list.scale!.current ? "bg-blue-500 text-zinc-950 font-medium" : "text-zinc-300 hover:bg-zinc-700"}`}
              >
                {lang === "ko" ? (STEPS[name] ?? name) : name}
                {list.scale!.set?.[i] && ` ${tr(lang, "(사용 중)", "(in use)")}`}
              </button>
            ))}
          </div>
        )}
        {list.adjust && (
          <div className="mx-1 my-1 p-1 rounded-[10px] bg-zinc-900 flex items-center gap-1 text-[13px]">
            <button type="button" disabled={busy} onClick={() => void act(press("left"), false)} aria-label={tr(lang, "낮추기", "Lower")} className="reynr-btn reynr-btn-small">
              −
            </button>
            <span className="flex-1 text-center text-zinc-200">{list.adjust}</span>
            <button type="button" disabled={busy} onClick={() => void act(press("right"), false)} aria-label={tr(lang, "높이기", "Raise")} className="reynr-btn reynr-btn-small">
              +
            </button>
          </div>
        )}
        {list.after && (
          <p data-list-after className="px-2.5 pt-1 pb-1.5 max-h-32 overflow-y-auto text-xs leading-5 text-zinc-400 whitespace-pre-line break-words">
            {list.after}
          </p>
        )}
        {list.kind === "text" && (
          <form
            className="px-1 pb-1 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (words.trim()) void act(() => writeField(list, words, terminal), true);
            }}
          >
            <input
              autoFocus
              value={words}
              disabled={busy}
              onChange={(e) => setWords(e.target.value)}
              aria-label={title}
              placeholder={list.field || undefined}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] bg-zinc-950 text-[13px] text-zinc-100 outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
            />
            <button type="submit" disabled={busy || !words.trim()} className="reynr-btn-primary reynr-btn-small shrink-0">
              {tr(lang, "확인", "OK")}
            </button>
          </form>
        )}
        {saves && (
          <div className="px-1 pt-1.5 pb-0.5 flex justify-end gap-1.5">
            {list.keys.session && (
              <button type="button" disabled={busy} onClick={() => void act(press("session"), true)} className="reynr-btn reynr-btn-small">
                {tr(lang, "이번 작업만", "Only this task")}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void save()} className="reynr-btn-primary reynr-btn-small">
              {tr(lang, "저장", "Save")}
            </button>
          </div>
        )}
        {list.actions.length > 0 && (
          <div data-list-offers className="px-1 pt-1.5 pb-0.5 flex flex-wrap gap-1.5">
            {list.actions.map((a) => (
              <button
                key={a.id}
                type="button"
                disabled={busy}
                title={a.ctrl ? `Ctrl+${a.ctrl.toUpperCase()}` : undefined}
                // The keyboard stays with the card.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => offer(a)}
                className="reynr-btn-soft reynr-btn-small bg-zinc-700!"
              >
                {lang === "ko" ? a.ko : a.en}
              </button>
            ))}
          </div>
        )}
        {list.terminalOnly.length > 0 && (
          <p data-terminal-only className="px-2.5 pt-1.5 pb-1 text-xs text-zinc-400 break-words">
            {tr(lang, "터미널에서만: ", "Only in the terminal: ")}
            {list.terminalOnly.map((h) => `${lang === "ko" ? h.ko : h.en}${h.key ? ` (${h.key})` : ""}`).join(", ")}
          </p>
        )}
        {(list.items.length > 0 || list.scale) && (
          <p className="px-2.5 pt-1.5 pb-1 text-xs text-zinc-400">
            {list.scale && list.items.length === 0
              ? tr(lang, "← → 로 고르고 Enter로 저장합니다", "← → to choose, Enter to save")
              : tr(lang, "↑ ↓ 로 고르고 Enter를 누릅니다", "↑ ↓ to choose, then Enter")}
          </p>
        )}
        {failed && (
          <p role="alert" className="px-2.5 pt-1 pb-1.5 text-xs text-rose-300">
            {tr(lang, "고르지 못했습니다. 터미널에서 골라 주세요.", "This could not be chosen. Choose it in the terminal.")}
          </p>
        )}
      </section>
    </div>
  );
}
