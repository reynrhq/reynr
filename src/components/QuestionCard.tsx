import { waitsFor } from "../lib/sessions";
import { useCallback, useEffect, useRef, useState } from "react";
import { LineIcon } from "./Icons";
import { answerField, answerInWords, chooseOption, readQuestion, sameQuestion, stepField, submitChosen, type CliQuestion, type DeckKey, type Key } from "../lib/cliQuestion";
import { giveHeight } from "../lib/commandNotes";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { writeSession } from "../lib/tauri";
import { useChoiceKeys } from "../lib/useChoiceKeys";
import { arrowKey, terminalText, type ReplyCli } from "../lib/terminalText";

const LOOK_MS = 300;
/** A press this soon after the question appeared was meant for what was there before. */
const SETTLE_MS = 500;
/** How long the next question may take to come after an answer. */
const NEXT_MS = 1500;

/** The answers of a card deck that are the same for every card. The others are the agent's own words. */
const deckLabel = (lang: UiLanguage, key: DeckKey | undefined): string | null =>
  key === "skip" ? tr(lang, "건너뛰기", "Skip")
    : key === "up" ? tr(lang, "메모 쓰기", "Write a note")
    : key === "down" ? tr(lang, "이전 카드로", "Back to the last card")
    : key === "enter" ? tr(lang, "보내기", "Send")
    : null;

/** Also what is chosen so far, which changes while the question stays the same. */
const sameView = (a: CliQuestion | null, b: CliQuestion | null) =>
  sameQuestion(a, b) && (!a!.choice?.keys || a!.subject === b!.subject) && a!.options.join("\n") === b!.options.join("\n") && String(a!.choice?.checked) === String(b!.choice?.checked);

/** The question the agent is waiting on, to be answered here when it is one that can be read for certain. */
export function QuestionCard({
  lang,
  sessionId,
  cli,
  message,
  onShowTerminal,
  onDone,
}: {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  message: string | null | undefined;
  onShowTerminal: () => void;
  /** The keyboard goes back to the message box. */
  onDone: () => void;
}) {
  const read = useCallback(() => readQuestion(terminalText(sessionId), cli), [sessionId, cli]);
  // In a terminal that is not tall enough omp's form scrolls, and Copilot shows nothing at all.
  useEffect(() => {
    if (cli !== "omp" && cli !== "copilot") return;
    giveHeight(sessionId, true);
    return () => giveHeight(sessionId, false);
  }, [cli, sessionId]);
  const [question, setQuestion] = useState<CliQuestion | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const shownAt = useRef(0);
  /** The screen shows no question for a moment before the next one. The card and its keyboard stay. */
  const answeredAt = useRef(0);
  useEffect(() => {
    let seen = "";
    const look = () => {
      const now = read();
      // A card of a deck flies in, with its words out of place until it rests.
      const words = now?.choice?.keys || now?.choice?.note ? `${now.ask}\n${now.subject}` : "";
      const rests = words === seen;
      seen = words;
      if (!rests) return;
      setQuestion((before) => {
        if (sameView(before, now) || (!now && Date.now() - answeredAt.current < NEXT_MS)) return before;
        if (!sameQuestion(before, now)) shownAt.current = Date.now();
        return now;
      });
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [read]);
  const cardRef = useRef<HTMLElement | null>(null);
  /** The last answer was given with the keyboard in the card. */
  const inCard = useRef(false);
  /** The user's own words, while they write them. */
  const [words, setWords] = useState<string | null>(null);
  const field = question?.choice?.field;
  const asked = question && `${question.ask}\n${field ? question.subject : question.options[0]}`;
  useEffect(() => setFailed(false), [question]);
  useEffect(() => setWords(null), [asked]);
  // Who answers with the keyboard goes on in the field that comes next.
  useEffect(() => {
    if (sending) return;
    const at = document.activeElement;
    // A field that was sent is disabled, and loses the keyboard in some web views.
    if (at === cardRef.current || (inCard.current && at === document.body)) (cardRef.current?.querySelector<HTMLElement>("[data-answer]") ?? cardRef.current)?.focus();
  }, [asked, sending]);

  const answer = async (index: number | "chosen" | "before" | "after", own?: string) => {
    if (!question || sending || Date.now() - shownAt.current < SETTLE_MS) return;
    inCard.current = Boolean(cardRef.current?.contains(document.activeElement));
    setSending(true);
    setFailed(false);
    // A field may have its cursor before or after what it holds.
    const press = (key: Key) =>
      writeSession(sessionId, key === "skip" ? "s" : key === "enter" ? "\r" : key === "space" ? " " : key === "erase" ? "\x7f\x1b[3~" : key === "approve" ? "\x11" : arrowKey(sessionId, key));
    const type = (text: string) => writeSession(sessionId, text);
    const steps = index === "before" || index === "after";
    const sent = await (steps
      ? stepField(question, index === "after" ? 1 : -1, { read, press })
      : field
      ? answerField(question, own ?? field.value, { read, press, type })
      : own !== undefined
      ? answerInWords(question, own, { read, press, type })
      : index === "chosen"
        ? submitChosen(question, { read, press })
        : chooseOption(question, index, { read, press })
    ).catch(() => false);
    if (!sent) setFailed(true);
    else {
      if (own !== undefined) setWords(null);
      // The screen changes a moment after the key. Choices of several go on at once.
      const more = steps || (own !== undefined ? !question.choice?.wordsEnd : typeof index === "number" && typeof question.choice?.checked?.[index] === "boolean");
      if (!more) answeredAt.current = Date.now();
      for (let waited = 0; waited < (more ? 150 : 1000); waited += 50) {
        await new Promise((r) => setTimeout(r, 50));
        const now = read();
        if (!more && now && !sameQuestion(question, now)) break;
      }
    }
    setSending(false);
  };
  const isOwn = (i: number) => question?.choice?.other === i && question.options[i] === "";
  const choose = (i: number) => (!field && isOwn(i) ? setWords("") : void answer(i));
  const shownOptions = question?.options.map((_, i) => i).filter((i) => !(question.choice?.checked && (question.choice.checked[i] ?? null) === null)) ?? [];
  const several = Boolean(question?.choice?.checked);
  const keyboard = useChoiceKeys({
    card: cardRef,
    items: field && !field.list ? [] : shownOptions.map((i) => ({ id: i, number: field ? null : i + 1 })),
    from: 0,
    same: asked ?? "",
    asks: true,
    onEnter: (i) => (i >= 0 ? choose(i) : undefined),
    onSide: field?.list ? (by) => void answer(by > 0 ? "after" : "before") : undefined,
    // Several can be chosen; the button below them answers.
    onPast: (by) => by > 0 && several && cardRef.current?.querySelector<HTMLElement>("[data-submit]")?.focus(),
    onLeave: onDone,
  });

  if (!question) {
    return (
      <div className="shrink-0 px-7 pt-2">
        <div role="alert" className="max-w-[720px] mx-auto pl-4 pr-2 py-2 rounded-2xl bg-zinc-800 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
          <LineIcon name="warning" className="w-3.5 h-3.5 text-amber-300" />
          <span className="flex-1 min-w-40 line-clamp-3 break-words text-zinc-200">
            {waitsFor(message) || tr(lang, "에이전트가 확인을 기다립니다", "The agent is waiting for you")}
          </span>
          <button type="button" onClick={onShowTerminal} className="reynr-btn-primary reynr-btn-small ml-auto shrink-0">
            {tr(lang, "터미널에서 답하기", "Reply in the terminal")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="min-h-0 shrink px-7 pt-2 flex flex-col">
      <section
        ref={cardRef}
        {...keyboard.props}
        role="alert"
        aria-label={tr(lang, "에이전트의 확인 질문", "Question from the agent")}
        className="outline-none focus-visible:ring-1 focus-visible:ring-blue-500 w-full max-w-[720px] mx-auto p-1.5 rounded-2xl bg-zinc-800 overflow-y-auto"
      >
        <header className="pl-2.5 pr-1 pt-1 pb-2 flex items-center gap-2.5 text-[13px]">
          <LineIcon name="warning" className="w-3.5 h-3.5 text-amber-300" />
          <span className="flex-1 min-w-0 break-words font-medium text-zinc-100">{question.choice?.review ? tr(lang, "이대로 답할까요?", "Send these answers?") : question.ask || tr(lang, "해당하면 고르세요", "Check it if it applies")}</span>
          <button type="button" onClick={onShowTerminal} className="reynr-btn reynr-btn-small shrink-0 text-zinc-400!">
            {tr(lang, "터미널에서 보기", "Open the terminal")}
          </button>
        </header>
        {question.subject && (
          <pre
            tabIndex={0}
            className="mx-1 mb-1.5 px-3 py-2 max-h-40 overflow-auto rounded-[10px] bg-zinc-950 font-mono text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap break-words"
          >
            {question.subject}
          </pre>
        )}
        {field && (
          <div className="px-1 pb-1 flex items-center gap-2">
            {field.list ? (
              <span className={`flex-1 min-w-0 h-9 px-1 rounded-[10px] flex items-center gap-2 text-[13px] text-zinc-100 ${keyboard.marked === null ? "bg-zinc-950" : "bg-zinc-700"}`}>
                <button type="button" disabled={sending} aria-label={tr(lang, "이전", "Previous")} onMouseDown={(e) => e.preventDefault()} onClick={() => void answer("before")} className="reynr-btn reynr-btn-small">‹</button>
                <span className="flex-1 min-w-0 truncate text-center">{field.value}</span>
                <span className="shrink-0 text-xs tabular-nums text-zinc-400">{field.list}</span>
                <button type="button" disabled={sending} aria-label={tr(lang, "다음", "Next")} onMouseDown={(e) => e.preventDefault()} onClick={() => void answer("after")} className="reynr-btn reynr-btn-small">›</button>
              </span>
            ) : (
              <input
                data-answer
                value={words ?? field.value}
                disabled={sending}
                onChange={(e) => setWords(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter" && !e.repeat && (words ?? field.value).trim()) void answer(0, words ?? field.value);
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    onDone();
                  }
                }}
                aria-label={question.ask}
                placeholder={field.hint || (question.choice?.note ? tr(lang, "메모를 쓰세요", "Write a note") : tr(lang, "답을 쓰세요", "Write your answer"))}
                className="flex-1 min-w-0 h-9 px-2.5 rounded-[10px] bg-zinc-950 text-[13px] text-zinc-100 outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
              />
            )}
            <button type="button" disabled={sending} onClick={() => void answer(0, words ?? field.value)} className="reynr-btn-primary reynr-btn-small shrink-0">
              {question.choice?.note ? ((words ?? field.value).trim() ? tr(lang, "메모 저장", "Save the note") : tr(lang, "메모 없이", "No note")) : field.list || (words ?? field.value).trim() ? tr(lang, "답하기", "Answer") : tr(lang, "비워 두고 답하기", "Leave it empty")}
            </button>
          </div>
        )}
        <ul hidden={Boolean(field)}>
          {question.options.map((option, i) => {
            const { choice } = question;
            const checked = choice?.checked?.[i] ?? null;
            const own = choice?.other === i;
            if (choice?.checked && checked === null) return null;
            if (own && words !== null) {
              return (
                <li key={i} className="px-2.5 py-1.5 flex items-center gap-2.5">
                  <input
                    autoFocus
                    value={words}
                    disabled={sending}
                    onChange={(e) => setWords(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter" && words.trim()) void answer(i, words);
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setWords(null);
                        cardRef.current?.focus();
                      }
                    }}
                    aria-label={tr(lang, "직접 쓴 답", "Your own answer")}
                    placeholder={tr(lang, "답을 쓰세요", "Write your answer")}
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] bg-zinc-950 text-[13px] text-zinc-100 outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                  />
                  <button type="button" disabled={sending || !words.trim()} onClick={() => void answer(i, words)} className="reynr-btn-primary reynr-btn-small shrink-0">
                    {choice?.wordsEnd ? tr(lang, "답하기", "Answer") : tr(lang, "추가", "Add")}
                  </button>
                </li>
              );
            }
            const written = own && option !== "";
            const label = deckLabel(lang, choice?.keys?.[i]) ?? (own && !written ? tr(lang, "직접 쓰기", "Write your own") : choice?.review ? [tr(lang, "보내기", "Send"), tr(lang, "취소", "Cancel")][i] ?? option : option);
            return (
              <li key={i}>
                <button
                  type="button"
                  disabled={sending || (written && Boolean(choice?.checked))}
                  aria-pressed={checked ?? undefined}
                  data-choice={i}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(i)}
                  className={`w-full min-h-9 px-2.5 py-1.5 rounded-[10px] flex items-start gap-2.5 text-left text-[13px] leading-6 text-zinc-200 hover:bg-zinc-700 hover:text-zinc-50 transition ${keyboard.marked === i ? "bg-zinc-700 text-zinc-50" : ""}`}
                >
                  <span className={`shrink-0 w-6 h-6 rounded-md text-center text-xs leading-6 tabular-nums flex items-center justify-center ${checked ? "bg-blue-500 text-zinc-950" : "bg-zinc-900 text-zinc-400"}`}>
                    {checked ? <LineIcon name="check" className="w-3.5 h-3.5" /> : i + 1}
                  </span>
                  <span className="min-w-0 break-words">
                    {label}
                    {choice?.notes[i] && <span className="block text-xs leading-5 text-zinc-400">{choice.notes[i]}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {question.choice?.checked && (
          <div className="px-1 pt-1.5 pb-0.5 flex justify-end">
            <button
              type="button"
              disabled={sending || !(question.choice.optional || question.choice.checked.some(Boolean))}
              data-submit
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp") return;
                e.preventDefault();
                cardRef.current?.focus();
              }}
              onClick={() => void answer("chosen")}
              className="reynr-btn-primary reynr-btn-small"
            >
              {tr(lang, "고른 것으로 답하기", "Answer with these")}
            </button>
          </div>
        )}
        <p className="px-2.5 pt-1.5 pb-1 text-xs text-zinc-400">{field?.list
            ? tr(lang, "← → 로 고르고 답하기를 누릅니다", "← → to choose, then Answer")
            : field
              ? tr(lang, "쓰고 Enter를 누릅니다", "Write, then press Enter")
              : several
                ? tr(lang, "↑ ↓ 로 옮기고 Enter로 고릅니다", "↑ ↓ to move, Enter to check")
                : tr(lang, "↑ ↓ 로 고르고 Enter를 누릅니다", "↑ ↓ to choose, then Enter")}</p>
        {failed && (
          <p role="alert" className="px-2.5 pt-1 pb-1.5 text-xs text-rose-300">
            {tr(lang, "답을 전달하지 못했습니다. 터미널에서 답해 주세요.", "Your answer was not delivered. Reply in the terminal.")}
          </p>
        )}
      </section>
    </div>
  );
}
