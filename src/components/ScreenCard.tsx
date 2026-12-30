import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pageStart } from "../lib/cliList";
import { readQuestion } from "../lib/cliQuestion";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { ctrlKey, ctrlKeysOf, keyFor, usesTab } from "../lib/screenKeys";
import { writeSession } from "../lib/tauri";
import { arrowKey, listIsOpen, screenLines, styledLines, terminalText, type ReplyCli, type StyledPart } from "../lib/terminalText";

const LOOK_MS = 80;
/** A key this soon after the page appeared was meant for what was there before. */
const SETTLE_MS = 400;

const LOOK: Record<NonNullable<StyledPart["look"]>, string> = {
  marked: "bg-zinc-700 text-zinc-50",
  faint: "text-zinc-500",
  strong: "text-zinc-50 font-semibold",
  color: "text-blue-400",
};

/** omp draws a frame at both sides, for which there is no room beside the chat's own. */
function withoutFrame(parts: StyledPart[]): StyledPart[] {
  const text = parts.map((p) => p.text).join("");
  if (!/^[│├╭╰]/.test(text) || !/[│┤╮╯]\s*$/.test(text)) return parts;
  const end = text.trimEnd().length - 1;
  let at = 0;
  return parts.map((p) => {
    const from = at;
    at += p.text.length;
    return { ...p, text: p.text.slice(Math.max(0, Math.min(p.text.length, 1 - from)), Math.max(0, end - from)) };
  });
}

/**
 * A page of a CLI with tabs, a search or two panes. What is chosen there shows only in its colours, so
 * it is not turned into buttons: the page itself is drawn, and the keys go to it as in the terminal.
 */
export function ScreenCard({ lang, sessionId, cli, command, onShowTerminal, onDone }: {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  command: string | null;
  onShowTerminal: () => void;
  onDone: () => void;
}) {
  const [rows, setRows] = useState<StyledPart[][]>([]);
  const pageRef = useRef<HTMLPreElement | null>(null);
  const shownAt = useRef(Date.now());
  useEffect(() => {
    let before = "";
    const look = () => {
      if (!listIsOpen(terminalText(sessionId))) return;
      const all = styledLines(sessionId, pageStart(screenLines(sessionId), cli));
      const next = cli === "omp" ? all.map(withoutFrame) : all;
      const seen = JSON.stringify(next);
      if (seen !== before) setRows(next);
      before = seen;
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [sessionId, cli]);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => {
    pageRef.current?.focus();
    return () => doneRef.current();
  }, []);

  // What is chosen stays in view. The tabs above it do too, as long as there is room.
  const chosen = rows.findIndex((parts) => /^\s*[│┃]?.{0,24}[❯›]\s/.test(parts.map((p) => p.text).join("")));
  useLayoutEffect(() => {
    const page = pageRef.current;
    const row = page?.children[chosen] as HTMLElement | undefined;
    if (!page || !row) return;
    const top = row.offsetTop - page.offsetTop;
    const room = page.clientHeight - row.offsetHeight * 3;
    if (top < room) page.scrollTop = 0;
    else if (top > page.scrollTop + room || top < page.scrollTop + row.offsetHeight) page.scrollTop = top - room;
  }, [chosen, rows]);

  const press = (keys: string) => {
    if (Date.now() - shownAt.current < SETTLE_MS) return;
    // The page may just have given way to the message box, or to a question.
    const screen = terminalText(sessionId);
    if (!listIsOpen(screen) || readQuestion(screen, cli)) return;
    void writeSession(sessionId, keys).catch(() => {});
  };
  const arrow = (to: "A" | "B" | "C" | "D") => arrowKey(sessionId, "up").replace("A", to);
  const buttons: [string, string, string][] = [
    ["↑", tr(lang, "위", "Up"), arrow("A")],
    ["↓", tr(lang, "아래", "Down"), arrow("B")],
    ["←", tr(lang, "왼쪽", "Left"), arrow("D")],
    ["→", tr(lang, "오른쪽", "Right"), arrow("C")],
    ["Tab", "Tab", "\t"],
    [tr(lang, "스페이스", "Space"), tr(lang, "스페이스", "Space"), " "],
    ["Enter", "Enter", "\r"],
    ["Esc", "Esc", "\x1b"],
  ];
  const page = rows.map((parts) => parts.map((p) => p.text).join("")).join("\n");
  const tab = usesTab(page);
  // Those the page names itself. What they do stands there too.
  for (const letter of ctrlKeysOf(page)) buttons.splice(-1, 0, [`Ctrl+${letter.toUpperCase()}`, `Ctrl+${letter.toUpperCase()}`, ctrlKey(letter)]);
  const title = command ?? tr(lang, "터미널 화면", "Terminal page");
  return (
    <div className="min-h-0 shrink px-2 pt-2 flex flex-col">
      <section aria-label={title} data-screen-card className="min-h-0 w-fit min-w-[min(720px,100%)] max-w-full mx-auto p-1.5 rounded-2xl bg-zinc-800 flex flex-col">
        <header className="shrink-0 pl-2.5 pr-1 pt-1 pb-2 flex items-center gap-1.5 text-[13px]">
          <span className="flex-1 min-w-0 break-words font-medium text-zinc-100">{title}</span>
          <button type="button" onClick={onShowTerminal} className="reynr-btn reynr-btn-small shrink-0 text-zinc-400!">
            {tr(lang, "터미널에서 보기", "Open the terminal")}
          </button>
        </header>
        <pre
          ref={pageRef}
          tabIndex={0}
          aria-label={tr(lang, `${title} 화면. 키보드로 고릅니다`, `Page of ${title}. Use the keyboard`)}
          onKeyDown={(e) => {
            const keys = keyFor(e.nativeEvent, arrow, page);
            if (keys === null) return;
            e.preventDefault();
            e.stopPropagation();
            press(keys);
          }}
          className="min-h-0 px-2 py-2 overflow-auto rounded-[10px] bg-zinc-950 font-mono text-xs leading-relaxed text-zinc-300 outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
        >
          {rows.map((parts, y) => (
            <div key={y} className="min-h-[1lh]">
              {parts.map((part, x) => (
                <span key={x} className={part.look ? LOOK[part.look] : undefined}>
                  {part.text}
                </span>
              ))}
            </div>
          ))}
        </pre>
        <div className="shrink-0 px-1 pt-1.5 pb-0.5 flex flex-wrap items-center gap-1">
          {buttons.filter(([label]) => label !== "Tab" || tab).map(([label, name, keys]) => (
            <button
              key={name}
              type="button"
              aria-label={name}
              // The keyboard stays with the page.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => press(keys)}
              className="reynr-btn-soft reynr-btn-small min-w-8"
            >
              {label}
            </button>
          ))}
          <span className="ml-auto px-1.5 text-xs text-zinc-400">{tr(lang, "키보드로도 고를 수 있습니다", "The keyboard works too")}</span>
        </div>
      </section>
    </div>
  );
}
