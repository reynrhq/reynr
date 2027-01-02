import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { WorkSummary } from "./Activity";
import { Composer, writeMessage } from "./Composer";
import { LineIcon, StatusMark } from "./Icons";
import { canTakeBack, takeWaiting } from "../lib/waitingMessages";
import { forkArgs } from "../lib/forkAt";
import { openPlaceMenu, urlMenu, type OpenFile } from "../lib/places";
import { promptSession } from "../lib/tauri";
import { endPictures, smallPicture } from "../lib/pictures";
import { ChatFind } from "./ChatFind";
import { PictureView } from "./PictureView";
import type { FolderState } from "./TaskFacts";
import { isFindKey } from "../lib/shortcuts";
import { CopyButton, Markdown } from "./Markdown";
import { cliName } from "../lib/clis";
import { earlierMessages } from "../lib/earlierMessages";
import { TurnChanges } from "./TurnChanges";
import type { CheckpointCompare } from "../lib/fileTabs";
import { PinnedAnswer } from "./PinnedAnswer";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { writeSession, type AgentStatus } from "../lib/tauri";
import { terminalText, type ReplyCli } from "../lib/terminalText";
import { ListCard, NO_LIST } from "./ListCard";
import { QuestionCard } from "./QuestionCard";
import { isForChat, opensInChat } from "../lib/chatLists";
import { readQuestion } from "../lib/cliQuestion";
import { isStartQuestion, useCliList } from "../lib/useCliList";
import { useStoppedEarly } from "../lib/useStoppedEarly";
import { forgetPlace, keepPlace, wayBack } from "../lib/chatPlace";
import { sendNow } from "../lib/sendNow";
import { awayConversation, isSaid, placed, remoteAddress, resultText, stoppedText, useCommandNotes, watchCommand, type CommandNote } from "../lib/commandNotes";
import { isEmpty } from "../lib/renew";
import { noteTakenBack, withoutTakenBack } from "../lib/takenBack";
import { whyStopped } from "../lib/failure";
import { answerOf, latestTurn, nextTurn, partsOf, wentOnWith } from "../lib/turns";
import { isHeld } from "../lib/heldMessage";
import { beginsWithin, keepSent, sentTo, stillPending, type SentMessage } from "../lib/sentMessages";
import { usePinnedAnswer } from "../lib/pinnedAnswer";
import { readEarlier, readEarlierUntil, useConversation } from "../lib/useConversation";

const REFRESH_MS = 3000;
/** How long after opening the changed files may still come in. */
const OPENING_MS = 5000;
/** How long after that the first reading of the record can take. */
const FIRST_READ_MS = 1500;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
/** How long after the end of the work the answer may still come in. */
const LAST_WORDS_MS = 6000;

/** Where the chat was opened. Done again while its parts come in, until the reader scrolls. */
interface Opened {
  put: () => void;
  top: number;
  until: number;
}

export interface ChatPaneProps {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  cwd: string;
  project: string | null;
  git: FolderState | null;
  status: AgentStatus;
  statusMessage?: string;
  /** An agent is changing this folder. */
  agentBusy: boolean;
  /** Go to the previous (-1) or next (1) instruction. Each request has its own number. */
  jump: { direction: -1 | 1; seq: number } | null;
  /** Changes when the keyboard should go to the question box; null while something else is in front. */
  focusRequest: number | null;
  /** Text size against the normal one. */
  scale: number;
  /** Just started, and nothing was asked yet. */
  fresh: boolean;
  /** The CLI took a message or a command, so it has started. A list it opens now is no question before the start. */
  onTaken: () => void;
  onShowTerminal: () => void;
  onRenew: () => void;
  onOpenChange: (path: string, checkpoint: CheckpointCompare) => void;
  onOpenFile: OpenFile;
  /** Files were put back. */
  onChanged: () => void;
  /** Opens a new task with the conversation up to a message, or an empty one. `back` counts the messages after it. */
  onFork: (conversation: string | null, text: string, back: number) => void;
  /** Opens a conversation of another folder as a new task of this one. */
  onBring: (conversation: string) => void;
  /** The CLI ended by itself or was left. The conversation stays, and nothing can be sent. */
  ended: EndedAgent | null;
}

export interface EndedAgent {
  /** It was in the middle of something. */
  working: boolean;
  /** Its conversation is known for certain. Otherwise the CLI shows its list. */
  known: boolean;
  onContinue: () => void;
  onFresh: () => void;
}

/**
 * The conversation of a session as a chat, with what each answer changed. What is written here is
 * typed into the terminal, where the agent runs. Its questions for permission can be answered here too.
 */
export default function ChatPane({
  lang,
  sessionId,
  cli,
  cwd,
  project,
  git,
  status,
  statusMessage,
  agentBusy,
  jump,
  focusRequest,
  scale,
  fresh,
  onTaken,
  onShowTerminal,
  onRenew,
  onOpenChange,
  onOpenFile,
  onChanged,
  onFork,
  onBring,
  ended,
}: ChatPaneProps) {
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const places = useMemo(() => ({ dir: cwd, open: ((...to) => openFileRef.current(...to)) as OpenFile }), [cwd]);
  const replies = useConversation({ sessionId, cli, cwd, status }, true, REFRESH_MS);
  const recorded = replies?.turns ?? [];
  const turns = withoutTakenBack(sessionId, recorded);
  const latest = latestTurn(turns);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastRef = useRef<HTMLElement | null>(null);
  // One that is taken back is no reason to move the page.
  const lastPrompt = recorded.length > 0 ? `${replies?.id}:${recorded[recorded.length - 1].at}` : null;
  const { list: opened, read, left } = useCliList(sessionId, cli, status);
  /** Changes when the keyboard should go back to the message box after a list. */
  const [listDone, setListDone] = useState(0);
  const isNew = fresh || (!!replies && isEmpty(replies));
  const working = status === "working" || status === "blocked";
  const stoppedEarly = useStoppedEarly(sessionId, cli, !working);
  /** When it was seen to come to rest. The record of a stopped turn gets its end a moment later. */
  const [restedAt, setRestedAt] = useState<number | null>(null);
  const [wasWorking, setWasWorking] = useState(working);
  if (wasWorking !== working) {
    setWasWorking(working);
    setRestedAt(working ? null : Date.now());
  }
  // Opened during work, it shows what is being written now, as the terminal did.
  const followRef = useRef(working);
  const openedRef = useRef(false);
  /** Just opened, and not scrolled since. */
  const openedAt = useRef<Opened | null>(null);
  /** Where the app scrolled to, until the reader scrolls. Only a place of their own is gone back to. */
  const autoTop = useRef<number | null>(null);
  useEffect(() => {
    if (!lastPrompt) return;
    const first = !openedRef.current;
    openedRef.current = true;
    const page = scrollRef.current;
    if (first && page) {
      const back = wayBack(sessionId, lastPrompt, followRef.current);
      if (!back && followRef.current) {
        page.scrollTop = page.scrollHeight;
        autoTop.current = page.scrollTop;
        return;
      }
      followRef.current = false;
      const put = () => {
        if (!back?.(page)) page.scrollTop = page.scrollHeight;
      };
      put();
      autoTop.current = page.scrollTop;
      const opened = { put, top: page.scrollTop, until: Date.now() + OPENING_MS };
      openedAt.current = opened;
      // The observer of the page's size waits for the next frame, which can take long to come.
      for (const ms of [0, 60, 300, 1200]) {
        setTimeout(() => {
          if (openedAt.current !== opened || !page.isConnected) return;
          opened.put();
          opened.top = page.scrollTop;
          autoTop.current = page.scrollTop;
        }, ms);
      }
      return;
    }
    // What was read before is shown first, and what came meanwhile a moment later. It still opens at the end.
    const opened = openedAt.current;
    if (page && opened && Date.now() < opened.until - OPENING_MS + FIRST_READ_MS) {
      opened.put = () => void (page.scrollTop = page.scrollHeight);
      opened.put();
      opened.top = page.scrollTop;
      autoTop.current = page.scrollTop;
      followRef.current = working;
      return;
    }
    // It comes into view, and once the steps and the answer reach the bottom they are followed. An
    // answer that is there already is read from its start.
    followRef.current = working;
    openedAt.current = null;
    lastRef.current?.scrollIntoView({ block: "start" });
    if (page) autoTop.current = page.scrollTop;
  }, [lastPrompt, sessionId]);

  const pin = usePinnedAnswer(sessionId, cli, cwd, replies);
  // Its page may have to be read first.
  const [goingTo, setGoingTo] = useState<number | null>(null);
  const goingRef = useRef(false);
  const goToPinned = async () => {
    const target = pin.turn;
    if (!target || goingRef.current) return;
    openedAt.current = null;
    followRef.current = false;
    goingRef.current = true;
    setLoading(true);
    setLoadFailed(false);
    try {
      await readEarlierUntil(sessionId, cli, cwd, target.from);
      setGoingTo(target.from);
    } catch {
      setLoadFailed(true);
    } finally {
      goingRef.current = false;
      setLoading(false);
    }
  };
  useLayoutEffect(() => {
    if (goingTo === null) return;
    setGoingTo(null);
    scrollRef.current?.querySelector(`article[data-from="${goingTo}"] ${pin.part === undefined ? "" : `[data-part="${pin.part}"] `}.reynr-prose`)?.scrollIntoView({ block: "start" });
  }, [goingTo]);

  // Shown until the CLI has written the question to its record.
  const [sent, setSentNow] = useState<SentMessage[]>(() => sentTo(sessionId));
  const setSent = useCallback(
    (next: SentMessage[]) => {
      keepSent(sessionId, next);
      setSentNow(next);
    },
    [sessionId]
  );
  /** The picture that is shown large. Kept here, for a message is drawn anew once the CLI has written it down. */
  const [large, setLarge] = useState<string | null>(null);
  const pending = stillPending(sent, turns);
  const noted = useCommandNotes(sessionId);
  const notes = useMemo(() => placed(noted, turns), [noted, turns]);
  const earlier = useMemo(() => earlierMessages([...turns.filter((t) => !t.aside).map((t) => t.prompt), ...sent.map((m) => m.text)]), [turns.length, lastPrompt, sent]);
  const openCommand = notes.find((n) => n.open)?.command ?? null;
  const list = isForChat(opened, openCommand) ? opened : null;
  /** What is open in the terminal and not shown here. */
  const asked = status === "blocked" && !list && readQuestion(terminalText(sessionId), cli) !== null;
  const inTerminal = list || asked ? null : (openCommand ?? (opened && status !== "blocked" ? "" : null));
  const modelMenu = list !== null && notes.some((n) => n.open && n.quiet) && !isStartQuestion(list);
  /** The model button was pressed. The menu is there at once, before the CLI has opened its list. */
  const [menuAsked, setMenuAsked] = useState(false);
  const [menuClosed, setMenuClosed] = useState(false);
  const closeMenu = (early: boolean) => {
    setMenuClosed(early);
    if (!early) left();
  };
  const menuCloser = useRef(() => {});
  /** False when its list is on the way already. */
  const askMenu = (asked: boolean): boolean => {
    setMenuClosed(false);
    if (asked && menuAsked) return false;
    setMenuAsked(asked);
    return true;
  };
  useEffect(() => {
    if (!menuAsked) return;
    if (modelMenu) return setMenuAsked(false);
    const timer = setTimeout(() => setMenuAsked(false), 5000);
    return () => clearTimeout(timer);
  }, [menuAsked, modelMenu]);
  // A command that was dealt with is not waited for.
  useEffect(() => {
    const left = sentTo(sessionId).filter((m) => !notes.some((n) => n.command === m.text && n.after === m.after));
    if (left.length !== sentTo(sessionId).length) setSent(left);
  }, [notes, sessionId, setSent]);
  const starting = pending.some((m) => !m.waiting);
  const pendingRef = useRef<HTMLElement | null>(null);
  const seenPending = useRef(pending.length);
  useEffect(() => {
    if (pending.length === 0) {
      seenPending.current = 0;
      // Taken up. Kept any longer, they could seem to wait again once their turns are out of sight.
      if (sentTo(sessionId).length > 0) setSent([]);
      return;
    }
    // One that was sent before the chat was left does not take the reader away from their place.
    if (pending.length > seenPending.current) {
      openedAt.current = null;
      followRef.current = true;
      // Where they read before is left, so a look at the terminal must not lead back there.
      forgetPlace(sessionId);
      pendingRef.current?.scrollIntoView({ block: starting ? "start" : "end" });
      autoTop.current = scrollRef.current?.scrollTop ?? null;
    }
    seenPending.current = pending.length;
    // Counted from when it was sent: the chat may have been left meanwhile.
    if (status === "working" || status === "blocked") return;
    const timer = setTimeout(() => setSent([]), beginsWithin(sentTo(sessionId), Date.now()));
    return () => clearTimeout(timer);
  }, [pending.length, starting, status, setSent, sessionId]);
  const statusRef = useRef(status);
  statusRef.current = status;
  // A question that came just as a message was typed holds it back, and cannot be answered before it is
  // sent. The daemon never presses Enter then, for that could approve something. Here the screen says that
  // the box comes first, twice in a row, and holds exactly what was sent from this chat.
  useEffect(() => {
    if (cli !== "claude" || status !== "blocked") return;
    let seen = 0;
    const timer = setInterval(() => {
      seen = isHeld(terminalText(sessionId), sentTo(sessionId)) ? seen + 1 : 0;
      if (seen < 2) return;
      // Once for each question. If it does not help, the user is sent to the terminal.
      clearInterval(timer);
      void writeSession(sessionId, "\r").catch(() => {});
    }, 300);
    return () => clearInterval(timer);
  }, [cli, status, sessionId]);
  const canSendNow = status === "working";
  const forkOf = (turn: (typeof turns)[number], i: number): Fork | undefined => {
    if (!replies || turn.aside || !turn.prompt || ended) return undefined;
    if (i === 0 && !replies.more) return { go: () => onFork(null, turn.prompt, 0) };
    if (cli === "copilot") return { why: tr(lang, "Copilot에는 원래 대화를 두고 갈라 시작하는 방법이 없습니다. 첫 글에서만 새로 시작할 수 있습니다", "Copilot can't fork a conversation and keep the first one. Only the first message can start anew") };
    if (working) return { why: tr(lang, "하던 일이 끝나면 누를 수 있습니다", "Possible once the work is done") };
    if (!forkArgs(cli, replies.id)) return undefined;
    return { go: () => onFork(replies.id, turn.prompt, turns.slice(i + 1).filter((t) => !t.aside && t.prompt).length) };
  };
  const takeUpNow = () => {
    const waiting = () => sentTo(sessionId).filter((m) => m.waiting).map((m) => m.text);
    void sendNow(sessionId, cli, lang, () => statusRef.current === "working", waiting)
      .then((left) => {
        if (left === null) return;
        setSent([]);
        writeMessage(sessionId, left);
      })
      .catch(() => {});
  };

  /** What became of a waiting message that was to be changed, when it could not be. */
  const [waitingNote, setWaitingNote] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  useEffect(() => setWaitingNote(null), [pending.length, status]);
  const takeOut = async (which: number, edit: boolean) => {
    if (taking) return;
    setTaking(true);
    setWaitingNote(null);
    const waiting = pending.filter((m) => m.waiting);
    const chosen = pending[which];
    try {
      const result = await takeWaiting(sessionId, cli, waiting.map((m) => m.text));
      if (result !== "taken") {
        setWaitingNote(
          result === "gone"
            ? tr(lang, "이미 전달되어 되돌릴 수 없습니다", "It was taken up already")
            : result === "busy"
              ? tr(lang, "터미널에 쓰던 글이나 질문이 있어 되돌리지 못했습니다", "There is unsent text or a question in the terminal")
              : tr(lang, "대기 중이던 글이 터미널 입력칸에 있습니다. 터미널에서 확인해 주세요", "The waiting message is in the box of the terminal. Please look there")
        );
        return;
      }
      setSent(sentTo(sessionId).filter((m) => !m.waiting));
      if (edit) writeMessage(sessionId, chosen.text);
      // The CLI gives them all back, so the others are sent again in their order.
      for (const m of waiting.filter((other) => other !== chosen)) {
        try {
          await promptSession(sessionId, m.text, lang, { cli });
          setSent([...sentTo(sessionId), { ...m, waiting: statusRef.current === "working", at: Date.now() }]);
        } catch {
          writeMessage(sessionId, m.text);
        }
      }
      setListDone((n) => n + 1);
    } finally {
      setTaking(false);
    }
  };

  /** When the reader last did something that scrolls; Infinity while a button of the mouse is down. */
  const inputAt = useRef(0);
  /** Whether that can move the page up. Turning the wheel down and pressing on words can't. */
  const canGoUp = useRef(true);
  /** They pressed what opens a part of the page, which has not changed its size yet. */
  const opensPart = useRef(false);
  useEffect(() => {
    // Only what can scroll the page: a click on a task or the Enter that sends moves nothing by itself.
    const inPage = (e: Event) => Boolean(scrollRef.current?.contains(e.target as Node | null));
    // The page may stand still before it moves, so the time counts from when it is drawn again.
    let drawn = 0;
    const acts = () => {
      inputAt.current = Date.now();
      cancelAnimationFrame(drawn);
      const again = (frames: number) => {
        drawn = requestAnimationFrame(() => {
          if (inputAt.current === Infinity) return;
          inputAt.current = Date.now();
          if (frames > 1) again(frames - 1);
        });
      };
      again(2);
    };
    const now = (e: Event) => {
      if (inputAt.current !== Infinity && inPage(e)) acts();
      if (inPage(e)) canGoUp.current = !(e instanceof WheelEvent && e.deltaY > 0);
      // Put back to its place once more, the page would undo a scroll it has not made yet.
      if (inPage(e) && !(e instanceof WheelEvent && e.ctrlKey)) openedAt.current = null;
      const page = scrollRef.current;
      if (!page || !followRef.current || !inPage(e) || !(e instanceof WheelEvent) || e.deltaY >= 0 || e.ctrlKey) return;
      // The page moves later than it is told, and must not be sent to its end before that.
      // WebKit may also have moved it already, so it is compared with the end, where it was.
      const end = page.scrollHeight - page.clientHeight;
      followRef.current = false;
      const look = () => {
        if (followRef.current || page.scrollTop < end - 2) return;
        // It was for something else, such as a list inside the page.
        followRef.current = true;
        page.scrollTop = page.scrollHeight;
      };
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(look, 300)));
    };
    const key = (e: KeyboardEvent) => {
      // Nor do the keys of a card with choices, or the page would be left where the card made it stop.
      const writes = (e.target as Element | null)?.closest?.("textarea, input, [data-choices], [data-screen-card]");
      if (!writes && SCROLL_KEYS.has(e.key) && inputAt.current !== Infinity) acts(), (canGoUp.current = true);
    };
    const down = (e: Event) => {
      if (!inPage(e)) return;
      inputAt.current = Infinity;
      // On the page itself is its scroll bar. The middle button scrolls wherever it is pressed.
      canGoUp.current = e.target === scrollRef.current || (e as PointerEvent).button === 1;
    };
    const click = (e: Event) => {
      if (inPage(e) && (e.target as Element).closest?.("[aria-expanded]")) opensPart.current = true;
    };
    const up = () => {
      if (inputAt.current === Infinity) inputAt.current = Date.now();
    };
    // A button that was let go outside the window is not told.
    const moved = (e: Event) => {
      if ((e as PointerEvent).buttons === 0) up();
      // Words are being selected, which scrolls at the edge of the page.
      else if (inputAt.current === Infinity) canGoUp.current = true;
    };
    const on = { capture: true, passive: true };
    const events = [["wheel", now], ["touchmove", now], ["pointerdown", down], ["pointerup", up], ["pointercancel", up], ["pointermove", moved], ["blur", up], ["click", click]] as const;
    events.forEach(([name, act]) => window.addEventListener(name, act, on));
    window.addEventListener("keydown", key, on);
    return () => {
      cancelAnimationFrame(drawn);
      events.forEach(([name, act]) => window.removeEventListener(name, act, on));
      window.removeEventListener("keydown", key, on);
    };
  }, []);
  const onScroll = () => {
    const page = scrollRef.current;
    if (!page) return;
    const byReader = actedAt(inputAt.current);
    const opened = openedAt.current;
    if (opened && Math.abs(page.scrollTop - opened.top) > 2) {
      if (byReader || Date.now() >= opened.until) openedAt.current = null;
      else {
        // The web view moved it, such as when something above was shorter for a moment.
        opened.put();
        opened.top = page.scrollTop;
        autoTop.current = page.scrollTop;
      }
    }
    note();
    if (autoTop.current !== null && Math.abs(page.scrollTop - autoTop.current) <= 2) return;
    // Moved by the page itself, such as while an answer comes in. That is no place of the reader.
    if (!byReader) return void (autoTop.current = page.scrollTop);
    autoTop.current = null;
    keepPlace(sessionId, lastPrompt, page);
  };

  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  const { note, hold } = useReadingPlace(scrollRef, turns.length > 0 || pending.length > 0, status === "blocked", followRef, working, openedAt, autoTop, inputAt, canGoUp, opensPart, onScrollRef);
  const firstFrom = turns[0]?.from;
  useLayoutEffect(hold, [hold, scale, firstFrom]);

  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const loadEarlier = () => {
    if (loading) return;
    setLoading(true);
    setLoadFailed(false);
    readEarlier(sessionId, cli, cwd)
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  };
  const [finding, setFinding] = useState<number | null>(null);
  const front = focusRequest !== null;
  useEffect(() => {
    if (!front) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isFindKey(e) || document.querySelector(".reynr-overlay") || !scrollRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      setFinding((n) => (n ?? 0) + 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [front]);
  const move = useCallback((direction: -1 | 1) => {
    const page = scrollRef.current;
    if (!page) return;
    openedAt.current = null;
    // Chosen by the reader, so it is their place.
    inputAt.current = Date.now();
    const top = page.getBoundingClientRect().top;
    // The one being read is within a few pixels of the top; go past it.
    const starts = [...page.querySelectorAll("article")].filter((a) => {
      const y = a.getBoundingClientRect().top - top;
      return direction < 0 ? y < -4 : y > 4;
    });
    (direction < 0 ? starts[starts.length - 1] : starts[0])?.scrollIntoView({ block: "start" });
  }, []);
  // A request made before the page was opened only opens it.
  const handledRef = useRef(jump?.seq);
  useEffect(() => {
    if (!jump || handledRef.current === jump.seq) return;
    handledRef.current = jump.seq;
    move(jump.direction);
  }, [jump, move]);

  return (
    <div
      className="absolute inset-0 z-[5] flex flex-col bg-zinc-900 text-zinc-100"
      style={{ "--chat-scale": scale } as CSSProperties}
      data-chat
      tabIndex={-1}
      aria-label={tr(lang, "채팅", "Chat")}
    >
      {pin.text && (
        <PinnedAnswer lang={lang} text={pin.text} places={places} onUnpin={pin.unpin} onGo={() => void goToPinned()} />
      )}
      {large && <PictureView lang={lang} path={large} onClose={() => setLarge(null)} />}
      {turns.length > 0 || pending.length > 0 ? (
        // In a small window a question must not take all the room: what was asked stays in view above it.
        <div className={`relative flex-1 flex flex-col ${status === "blocked" ? "min-h-24" : "min-h-0"}`}>
        {finding !== null && (
          <ChatFind
            lang={lang}
            page={scrollRef}
            focused={finding}
            more={Boolean(replies?.more)}
            loading={loading}
            onLoadMore={loadEarlier}
            onMove={() => {
              openedAt.current = null;
              followRef.current = false;
              // Chosen by the reader, so it is their place.
              inputAt.current = Date.now();
            }}
            onClose={() => {
              setFinding(null);
              setListDone((n) => n + 1);
            }}
          />
        )}
        {turns.length > 1 && finding === null && (
          <div className="reynr-chat-jump absolute z-10 top-1 right-3 flex">
            <button
              type="button"
              onClick={() => move(-1)}
              className="reynr-icon-btn"
              aria-label={tr(lang, "이전 지시", "Previous instruction")}
              title={tr(lang, "이전 지시", "Previous instruction")}
            >
              <LineIcon name="arrowUp" />
            </button>
            <button
              type="button"
              onClick={() => move(1)}
              className="reynr-icon-btn"
              aria-label={tr(lang, "다음 지시", "Next instruction")}
              title={tr(lang, "다음 지시", "Next instruction")}
            >
              <LineIcon name="arrowDown" />
            </button>
          </div>
        )}
        <div ref={scrollRef} onScroll={onScroll} className="reynr-chat flex-1 min-h-0 overflow-y-auto [overflow-anchor:none]">
          <div className="max-w-[720px] mx-auto px-7">
            {replies?.more && (
              <div className="pt-4 -mb-3 flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={loadEarlier}
                  aria-busy={loading}
                  className="px-3 py-1.5 rounded-lg hover:bg-zinc-800 text-xs text-zinc-400 hover:text-zinc-200 transition-colors"
                >
                  {loading ? tr(lang, "불러오는 중", "Loading") : tr(lang, "이전 대화 더 보기", "Show earlier messages")}
                </button>
                {loadFailed && (
                  <p role="alert" className="text-xs text-rose-300">
                    {tr(lang, "이전 대화를 읽지 못했습니다. 다시 눌러 주세요.", "Couldn't read the earlier messages. Try again.")}
                  </p>
                )}
              </div>
            )}
            {/* Sent before the first message. */}
            {!replies?.more && <CommandNotes lang={lang} cli={cli} onShowTerminal={onShowTerminal} onBring={onBring} notes={notes.filter((n) => !n.open && !isSaid(n) && n.after === null)} />}
            {turns.map((turn, i) => {
              const last = i === turns.length - 1;
              const current = turn === latest;
              const next = turn.aside ? undefined : nextTurn(turns, turn);
              // Asked while the agent worked. The work above it stays in view, so it does not fill the page.
              const beside = turn.aside && !!latest && ((working && !starting) || (latest.ended ?? "") > (turn.at ?? ""));
              return (
                <article
                  key={turn.prompt ? turn.from : "start"}
                  ref={last ? lastRef : undefined}
                  data-from={turn.from}
                  className={`group/turn pt-9 ${last ? `${beside ? "" : "min-h-full"} pb-12` : "pb-3"}`}
                >
                  <Asked
                    lang={lang}
                    onPicture={setLarge}
                    text={turn.prompt}
                    fork={forkOf(turn, i)}
                  />
                  {partsOf(turn).map((part, n, parts) => {
                    // Answers after which it worked on stay as they are, with what it does now below them.
                    const newest = n === parts.length - 1;
                    // A line on the way needs no buttons. It can be selected like any other text.
                    const remark = !!part.remark && !part.reply.includes("\n") && part.reply.length <= 240;
                    return (
                      <div key={n} data-part={n} className={n > 0 && (part.reply || part.steps.length > 0) ? "mt-5" : undefined}>
                        <WorkSummary
                          lang={lang}
                          turn={part}
                          restedAt={newest && current ? restedAt : null}
                          working={newest && current && !starting && (status === "working" || status === "blocked")}
                        />
                        {part.reply && (
                          <>
                            <Markdown text={part.reply} lang={lang} places={places} />
                            {(!remark || pin.isPinned(turn, n)) && <div className={`mt-1.5 -ml-2 flex transition-opacity ${((last || current) && newest) || pin.isPinned(turn, n) ? "" : "opacity-0 group-hover/turn:opacity-100 focus-within:opacity-100"}`}>
                              <CopyButton text={part.reply} lang={lang} label={tr(lang, "답변 복사", "Copy answer")} />
                              {turn.prompt && (
                                <button
                                  type="button"
                                  aria-pressed={pin.isPinned(turn, n)}
                                  onClick={() => pin.toggle(turn, n)}
                                  data-on={pin.isPinned(turn, n)}
                                  className="reynr-icon-btn"
                                  aria-label={tr(lang, "위에 고정", "Pin to the top")}
                                  title={pin.isPinned(turn, n) ? tr(lang, "고정 풀기", "Unpin") : tr(lang, "위에 고정", "Pin to the top")}
                                >
                                  <LineIcon name="pin" className={`w-3.5 h-3.5 ${pin.isPinned(turn, n) ? "fill-current" : ""}`} />
                                </button>
                              )}
                            </div>}
                          </>
                        )}
                      </div>
                    );
                  })}
                  {turn.waits && <StatusMark status="working" lang={lang} />}
                  {turn.lost && !(current && working) ? (
                    <p className="text-xs text-zinc-500">
                      {current
                        ? tr(lang, "다시 시작하면서 중단됐습니다. '계속해 줘'라고 보내면 이어서 합니다", "Interrupted by a restart. Send 'continue' to have it go on")
                        : tr(lang, "다시 시작하면서 중단됐습니다", "Interrupted by a restart")}
                    </p>
                  ) : answerOf(turn)
                    ? turn.cut &&
                      wentOnWith(turn, next) && (
                        <p className="text-xs text-zinc-500">{tr(lang, "답변을 멈추고 아래 지시로 이어졌습니다", "Stopped here to go on with the message below")}</p>
                      )
                    : !turn.waits &&
                      (current ? (!!turn.stopped || stoppedEarly) && !working : true) && (
                        <p className="text-xs text-zinc-500">
                          {wentOnWith(turn, next)
                            ? tr(lang, "아래 지시로 이어졌습니다", "Went on with the message below")
                            : turn.stopped || (current && stoppedEarly)
                              ? tr(lang, "중단했습니다", "You stopped it")
                              : tr(lang, "답변 없이 끝났습니다", "Ended without an answer")}
                        </p>
                      )}
                  {!turn.aside && <TurnChanges
                    lang={lang}
                    sessionId={sessionId}
                    cli={cli}
                    cwd={cwd}
                    turn={turn}
                    near={turns.slice(Math.max(0, i - 5), i + 6).filter((t) => !t.aside)}
                    finished={!current || (status !== "working" && status !== "blocked")}
                    agentBusy={agentBusy}
                    onOpen={onOpenChange}
                    onChanged={onChanged}
                  />}
                  <CommandNotes lang={lang} cli={cli} onShowTerminal={onShowTerminal} onBring={onBring} notes={notes.filter((n) => !n.open && !isSaid(n) && n.after === turn.at)} />
                </article>
              );
            })}
            {pending.map((m, i) => (
              <article
                key={`${m.after}:${i}`}
                ref={i === pending.length - 1 ? pendingRef : undefined}
                className={m.waiting ? "pb-3" : "pt-9 pb-12 min-h-full"}
              >
                <Asked lang={lang} text={m.text} waiting={m.waiting} onPicture={setLarge} />
                {m.waiting ? (
                  <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-xs text-zinc-500">
                    {waitingNote && i === pending.length - 1 && <span role="status" className="text-amber-300">{waitingNote}</span>}
                    <span title={tr(lang, "하던 일이 한 단계 끝나면 이어서 전달됩니다.", "The agent takes it up after its current step.")}>
                      {tr(lang, "대기 중", "Waiting")}
                    </span>
                    {canSendNow && (
                      <button
                        type="button"
                        onClick={takeUpNow}
                        title={tr(lang, "하던 단계를 기다리지 않고 바로 전달합니다 (Ctrl+Enter)", "Does not wait for the current step (Ctrl+Enter)")}
                        className="text-zinc-300 hover:text-zinc-100 hover:underline"
                      >
                        {tr(lang, "바로 보내기", "Send now")}
                      </button>
                    )}
                    {canSendNow && !canTakeBack(cli) && (
                      <span title={tr(lang, "Codex는 이미 받은 글을 하던 일을 멈춰야만 돌려줍니다.", "Codex gives a message back only when its work is stopped.")}>
                        {tr(lang, "고치거나 지울 수 없음", "Can't be changed")}
                      </span>
                    )}
                    {canSendNow && canTakeBack(cli) && (
                      <>
                        <button type="button" disabled={taking} onClick={() => void takeOut(i, true)} title={tr(lang, "보내지 않고 입력칸으로 가져옵니다", "Takes it back into the box")} className="text-zinc-300 hover:text-zinc-100 hover:underline">
                          {tr(lang, "고치기", "Edit")}
                        </button>
                        <button type="button" disabled={taking} onClick={() => void takeOut(i, false)} title={tr(lang, "보내지 않고 지웁니다", "Deletes it without sending")} className="text-zinc-300 hover:text-zinc-100 hover:underline">
                          {tr(lang, "지우기", "Delete")}
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  <StatusMark status="working" lang={lang} />
                )}
              </article>
            ))}
          </div>
        </div>
        </div>
      ) : notes.some((n) => !n.open && !isSaid(n)) ? (
        <div className="reynr-chat flex-1 min-h-0 overflow-y-auto">
          <div className="max-w-[720px] mx-auto px-7 pb-12">
            <CommandNotes lang={lang} cli={cli} onShowTerminal={onShowTerminal} onBring={onBring} notes={notes.filter((n) => !n.open && !isSaid(n))} />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center p-8 text-center">
          <div className="max-w-xs space-y-3">
            <p className="text-[13px] text-zinc-300">
              {isNew
                ? tr(lang, "아래에 시킬 일을 쓰면 시작합니다", "Write what to do below to start")
                : replies === undefined
                ? tr(lang, "대화를 불러오는 중", "Loading the conversation")
                : tr(lang, "아직 나눈 대화가 없습니다", "No conversation yet")}
            </p>
            {!isNew && replies !== undefined && (
              <>
                <p className="text-xs leading-relaxed text-zinc-500">
                  {tr(
                    lang,
                    "아래에 시킬 일을 쓰면 여기에서 대화가 이어집니다.",
                    "Write what to do below and the conversation continues here."
                  )}
                </p>
                <button
                  type="button"
                  onClick={onShowTerminal}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 transition"
                >
                  {tr(lang, "터미널로 가기", "Go to the terminal")}
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {list && !modelMenu && (
        <ListCard
          lang={lang}
          sessionId={sessionId}
          cli={cli}
          list={list}
          read={read}
          command={openCommand}
          onShowTerminal={onShowTerminal}
          onDone={() => setListDone((n) => n + 1)}
        />
      )}
      {status === "blocked" && !list && (inTerminal === null || opensInChat(inTerminal)) && (
        <QuestionCard lang={lang} sessionId={sessionId} cli={cli} message={statusMessage} onShowTerminal={onShowTerminal} onDone={() => setListDone((n) => n + 1)} />
      )}
      {status === "failed" && <WhyStopped lang={lang} read={() => whyStopped(sessionId, cli, statusMessage)} reply={latest ? answerOf(latest) : ""} />}
      {ended && (
        <div className="shrink-0 px-7 pt-2">
          <div role="status" data-ended className="max-w-[720px] mx-auto px-4 py-3 rounded-2xl bg-zinc-800 flex flex-wrap items-center gap-x-3 gap-y-2.5">
            <LineIcon name="warning" className={`w-4 h-4 shrink-0 ${ended.working ? "text-rose-300" : "text-zinc-400"}`} />
            <div className="flex-1 min-w-[200px]">
              <p className="text-[13px] text-zinc-100">
                {ended.working ? tr(lang, `${cliName(cli)}가 일하던 중에 꺼졌습니다`, `${cliName(cli)} ended while it was working`) : tr(lang, `${cliName(cli)}가 꺼졌습니다`, `${cliName(cli)} has ended`)}
              </p>
              <p className="mt-0.5 text-xs text-zinc-400">
                {ended.known
                  ? tr(lang, "대화와 바뀐 파일은 그대로 있습니다", "The conversation and the changed files are still there")
                  : tr(lang, "어느 대화였는지 확실하지 않아, 이어서 하면 고를 수 있게 목록을 보여 줍니다", "It is not certain which conversation it was, so a list to choose from is shown")}
              </p>
            </div>
            <span className="flex gap-1.5">
              <button type="button" onClick={ended.onFresh} className="reynr-btn reynr-btn-small">{tr(lang, "새 대화로 시작", "Start a new one")}</button>
              <button type="button" onClick={ended.onContinue} className="reynr-btn-primary reynr-btn-small">{tr(lang, "이어서 하기", "Go on")}</button>
            </span>
          </div>
        </div>
      )}
      <Composer
        off={ended !== null}
        lang={lang}
        sessionId={sessionId}
        cli={cli}
        cwd={cwd}
        project={project}
        git={git}
        conversation={replies?.id ?? null}
        earlier={earlier}
        status={status}
        asked={[...pending.map((m) => m.text), ...(latest ? [latest.prompt] : [])]}
        onTakenBack={(text) => {
          noteTakenBack(sessionId, text);
          setSent([]);
        }}
        onSendNow={canSendNow ? takeUpNow : null}
        focusRequest={focusRequest === null ? null : focusRequest + listDone}
        scale={scale}
        first={turns.length === 0}
        onSent={(text, before, quiet) => {
          onTaken();
          const after = turns[turns.length - 1]?.at ?? null;
          if (!quiet) setSent([...pending, { text, after, waiting: status === "working", at: Date.now() }]);
          if (text.startsWith("/")) {
            const free = status !== "working";
            void watchCommand(sessionId, cli, text, after, before, () => free && statusRef.current === "working", quiet, !free, latest?.reply ?? "");
          }
        }}
        onMenu={askMenu}
        onCloseMenu={() => menuCloser.current()}
        menuShown={(modelMenu || menuAsked) && !menuClosed}
        menu={
          (modelMenu || menuAsked) && (
            <ListCard lang={lang} sessionId={sessionId} cli={cli} list={modelMenu && list ? list : NO_LIST} read={read} command={openCommand} menu waiting={!modelMenu} closed={menuClosed} onClose={closeMenu} closer={menuCloser} onShowTerminal={onShowTerminal} onDone={() => setListDone((n) => n + 1)} />
          )
        }
        openList={inTerminal}
        // One that belongs here may still be loading.
        openListLate={inTerminal !== null && (inTerminal === "" ? opened?.kind === "other" : opensInChat(inTerminal))}
        onShowTerminal={onShowTerminal}
        onRenew={onRenew}
      />
    </div>
  );
}

/** The empty space below the last turn (`pb-12`). */
const TURN_END_PX = 48;

/** Whether the reader did something that scrolls or opens a part a moment ago. */
const actedAt = (at: number) => Date.now() - at < 500;

const sizeOf = (page: HTMLElement) => `${page.clientWidth}x${page.clientHeight}`;

/**
 * Keeps the same words in view when text above them changes size or more is put in front: the end
 * if the end was in view, else what is at the top. The agent's question leaves little room, so then
 * the start of what was asked last stays in view, unless the answer so far would not fit in the page without the question. While `follow` is set the end
 * stays in view as the answer grows, until the reader scrolls up, and again once they are back there.
 *
 * The files an answer changed come in after the chat is shown. WebKit does not make up for text that
 * grows above what is being read, so `anchor` does. Chromium's own way is off, or both would act.
 */
function useReadingPlace(
  ref: RefObject<HTMLDivElement | null>,
  shown: boolean,
  asking: boolean,
  follow: RefObject<boolean>,
  working: boolean,
  opened: RefObject<Opened | null>,
  autoTop: RefObject<number | null>,
  inputAt: RefObject<number>,
  canGoUp: RefObject<boolean>,
  opensPart: RefObject<boolean>,
  onScroll: RefObject<() => void>
) {
  // While it works, and until the last words came, whatever makes the page longer is followed. Later
  // too, since agents in the background go on after "done", but not when the reader opens something.
  const until = useRef(0);
  useEffect(() => {
    until.current = working ? Infinity : Math.min(until.current, Date.now() + LAST_WORDS_MS);
  }, [working]);
  const askingRef = useRef(asking);
  askingRef.current = asking;
  const place = useRef<{ end: true } | { end: false; part: Element; share: number; gap: number } | null>(null);
  const anchor = useRef<{ part: Element; y: number } | null>(null);
  const size = useRef("");
  const lastTop = useRef(0);
  /** How high the page was when it was looked at last. */
  const lastHeight = useRef(0);
  /** The most room the page had in a window of this height, so without the agent's question. */
  const room = useRef({ of: 0, px: 0 });
  const note = useCallback(() => {
    const page = ref.current;
    if (!page || page.clientHeight === 0) return;
    // The page has just changed size, which moved the end out of view. The place is held first.
    if (size.current && size.current !== sizeOf(page)) return;
    // The web view also moves up by itself, when the page gets shorter.
    const up = page.scrollTop < lastTop.current - 2;
    const acted = actedAt(inputAt.current);
    const pulledUp = up && acted && !canGoUp.current;
    if (up && acted && canGoUp.current) follow.current = false;
    // More can have come in since the reader scrolled to what was the end then.
    const wentToEnd = page.scrollTop > lastTop.current + 2 && acted && lastHeight.current - page.scrollTop - page.clientHeight < 24;
    lastTop.current = page.scrollTop;
    lastHeight.current = page.scrollHeight;
    const top = page.getBoundingClientRect().top;
    const part = [...page.querySelectorAll("article > *, article > [data-part] > *, article .reynr-prose > *")].find(
      (e) => !e.querySelector(".reynr-prose") && !e.matches(".reynr-prose") && e.getBoundingClientRect().bottom > top
    );
    const box = part?.getBoundingClientRect();
    // The last question if it is in view: a short answer leaves room for earlier ones above it.
    const last = [...page.querySelectorAll("article")].pop();
    const lastY = last ? last.getBoundingClientRect().top - top : -1;
    if (last && lastY >= 0 && lastY < page.clientHeight) anchor.current = { part: last, y: lastY };
    else anchor.current = part && box ? { part, y: box.top - top } : null;
    if (wentToEnd || (pulledUp && place.current?.end) || page.scrollHeight - page.scrollTop - page.clientHeight < 24) {
      place.current = { end: true };
      // Back at the end, it is followed again.
      follow.current = true;
      return;
    }
    if (!part || !box) return;
    place.current = { end: false, part, share: Math.max(0, top - box.top) / box.height, gap: Math.max(0, box.top - top) };
  }, [ref, follow, opened, inputAt, canGoUp]);
  const hold = useCallback(() => {
    const page = ref.current;
    const at = place.current;
    if (!page || !at || page.clientHeight === 0) return;
    if (at.end) page.scrollTop = page.scrollHeight;
    else if (at.part.isConnected) {
      const box = at.part.getBoundingClientRect();
      page.scrollTop += box.top + at.share * box.height - at.gap - page.getBoundingClientRect().top;
    }
  }, [ref]);
  useEffect(() => {
    const page = ref.current;
    if (!page?.firstElementChild) return;
    size.current = "";
    /** Goes back up to what was asked last, if it was in view together with the end before the question came. */
    const showAsked = () => {
      const start = [...page.querySelectorAll("article")].pop();
      if (start && start.getBoundingClientRect().height - TURN_END_PX <= room.current.px) page.scrollTop += Math.min(0, start.getBoundingClientRect().top - page.getBoundingClientRect().top);
    };
    const watch = new ResizeObserver(() => {
      if (page.clientHeight === 0) return;
      const now = sizeOf(page);
      const opens = opensPart.current;
      opensPart.current = false;
      if (room.current.of !== window.innerHeight) room.current = { of: window.innerHeight, px: 0 };
      room.current.px = Math.max(room.current.px, page.clientHeight);
      // The reader may have scrolled without the page having been told yet.
      if (actedAt(inputAt.current) && Math.abs(page.scrollTop - lastTop.current) > 2) onScroll.current();
      if (opened.current && Date.now() < opened.current.until) {
        opened.current.put();
        opened.current.top = page.scrollTop;
        if (autoTop.current !== null) autoTop.current = page.scrollTop;
        size.current = now;
        note();
        return;
      }
      // A new answer makes the page longer without moving what is being read.
      if (size.current && size.current !== now) {
        const toEnd = follow.current || place.current?.end;
        const inView = askingRef.current && toEnd;
        // A message that was sent goes to the end, wherever was read before.
        if (toEnd) page.scrollTop = page.scrollHeight;
        else hold();
        if (inView) showAsked();
      } else if (follow.current && (Date.now() < until.current || !(opens || actedAt(inputAt.current)))) {
        page.scrollTop = page.scrollHeight;
        if (askingRef.current) showAsked();
      }
      else if (size.current && anchor.current?.part.isConnected) {
        const { part, y } = anchor.current;
        const moved = part.getBoundingClientRect().top - page.getBoundingClientRect().top - y;
        if (Math.abs(moved) > 1) page.scrollTop += moved;
      }
      if (autoTop.current !== null) autoTop.current = page.scrollTop;
      size.current = now;
      // Moved by the app, which is no sign that the reader went up.
      lastTop.current = page.scrollTop;
      note();
    });
    watch.observe(page);
    watch.observe(page.firstElementChild);
    return () => watch.disconnect();
  }, [ref, shown, note, hold, follow, opened, autoTop, inputAt, opensPart, onScroll]);
  return { note, hold };
}

/** An error ended the work, such as a subscription that is used up. Claude Code says so as its answer. */
function WhyStopped({ lang, read, reply }: { lang: UiLanguage; read: () => string | null; reply: string }) {
  const [reason, setReason] = useState(read);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    // The CLI may write it a moment after it said that it stopped.
    const look = () => setReason((before) => readRef.current() ?? before);
    look();
    const timer = setInterval(look, 500);
    return () => clearInterval(timer);
  }, []);
  if (reason && reply.includes(reason)) return null;
  return (
    <div className="shrink-0 px-7 pt-2">
      <div role="status" data-failed className="max-w-[720px] mx-auto px-4 py-2 rounded-2xl bg-zinc-800 flex items-center gap-x-3 text-[13px]">
        <LineIcon name="warning" className="w-3.5 h-3.5 text-amber-300" />
        <span className="flex-1 min-w-0 line-clamp-3 break-words text-zinc-200">
          {reason ?? tr(lang, "오류로 멈췄습니다. 이유는 터미널에 있습니다.", "Stopped by an error. The terminal says why.")}
        </span>
      </div>
    </div>
  );
}

/** Commands without an answer and what became of them, drawn like the rest of the conversation. */
function CommandNotes({ lang, cli, notes, onShowTerminal, onBring }: { lang: UiLanguage; cli: ReplyCli; notes: CommandNote[]; onShowTerminal: () => void; onBring: (conversation: string) => void }) {
  return notes.map((n, i) => n.helpers !== undefined ? (
    <p key={i} data-stopped className="pt-3 text-xs text-zinc-500">{stoppedText(lang, n.helpers)}</p>
  ) : (
    <div key={i} data-command className="pt-9">
      <Asked lang={lang} text={n.command} />
      <p className="text-[13px] leading-relaxed text-zinc-400 break-words">
        {n.silent === "nothing"
          ? tr(lang, `명령을 보냈습니다. ${cliName(cli)}가 화면에 남긴 결과는 없습니다.`, `Sent. ${cliName(cli)} wrote no result on its screen.`)
          : n.silent
            ? tr(lang, "명령을 보냈습니다. 결과는 터미널에서 볼 수 있습니다.", "Sent. The result is in the terminal.")
            : resultText(lang, n)}
        {remoteAddress(n.result) && (
          <button type="button" data-remote-address onClick={(e) => openPlaceMenu(e, remoteAddress(n.result)!, urlMenu(lang, remoteAddress(n.result)!))} className="ml-1.5 text-left text-zinc-200 underline underline-offset-2 break-all">
            {remoteAddress(n.result)}
          </button>
        )}
        {n.silent && (
          <button type="button" onClick={onShowTerminal} className="ml-2 text-zinc-200 hover:underline">
            {tr(lang, "터미널 보기", "Show the terminal")}
          </button>
        )}
      </p>
      {awayConversation(n.result) && (
        <button type="button" onClick={() => onBring(awayConversation(n.result)!)} className="reynr-btn reynr-btn-soft mt-2">
          {tr(lang, "새 작업으로 가져오기", "Bring it into a new task")}
        </button>
      )}
    </div>
  ));
}

/** As large before it is read and when its file is gone, so that nothing below it moves. */
function SentPicture({ lang, path, onOpen }: { lang: UiLanguage; path: string; onOpen?: (path: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    void smallPicture(path).then((found) => here && setUrl(found));
    return () => void (here = false);
  }, [path]);
  const name = tr(lang, "그림", "Picture");
  const frame = "h-[68px] w-[104px] grid place-items-center overflow-hidden rounded-[10px] border border-zinc-700 bg-zinc-900 text-zinc-400 text-xs";
  if (!url || !onOpen) {
    return (
      <span title={path} className={frame}>
        {url ? <img src={url} alt={name} draggable={false} className="h-full w-full object-cover" /> : <span className="inline-flex items-center gap-1"><LineIcon name="file" className="w-3 h-3" />{name}</span>}
      </span>
    );
  }
  return (
    <button type="button" title={path} aria-label={tr(lang, "그림 크게 보기", "View picture")} onClick={() => onOpen(path)} className={`${frame} cursor-zoom-in hover:border-zinc-500`}>
      <img src={url} alt={name} draggable={false} className="h-full w-full object-cover" />
    </button>
  );
}

/** To start again from a message, or why that is not possible now. */
type Fork = { go: () => void } | { why: string };

/** What the user asked, on their side of the chat. */
function Asked({ lang, text, waiting = false, fork, onPicture }: { lang: UiLanguage; text: string; waiting?: boolean; fork?: Fork; onPicture?: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const { words, pictures } = useMemo(() => endPictures(text), [text]);
  const [long, setLong] = useState(false);
  const textRef = useRef<HTMLParagraphElement | null>(null);
  useLayoutEffect(() => {
    const p = textRef.current;
    if (!p) return;
    // Whether something is hidden depends on the width and the text size.
    const look = () => !open && setLong(p.scrollHeight > p.clientHeight + 1);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(p);
    return () => watch.disconnect();
  }, [text, open]);
  return (
    <div className="group/asked mb-1">
    <div className={`ml-auto w-fit max-w-[78%] px-4 py-2.5 rounded-2xl ${waiting ? "border border-dashed border-zinc-600 text-zinc-300" : "bg-zinc-800 text-zinc-100"}`}>
      {/* The space around it is outside, or the first hidden line would show in it. */}
      {words.length > 0 && <p ref={textRef} className={`reynr-chat-text leading-relaxed whitespace-pre-wrap break-words ${open ? "" : "line-clamp-[10]"}`}>
        {words.map((part, i) =>
          part.picture ? (
            <span key={i} title={part.text} className="inline-flex items-center gap-1 px-1.5 rounded-md bg-zinc-700 text-zinc-300 text-[0.9em]">
              <LineIcon name="file" className="w-3 h-3" />
              {tr(lang, "그림", "Picture")}
            </span>
          ) : (
            part.text
          )
        )}
      </p>}
      {pictures.length > 0 && (
        <div className={`flex flex-wrap gap-2 ${words.length > 0 ? "mt-2 mb-1" : "my-1"}`}>
          {pictures.map((path, i) => <SentPicture key={i} lang={lang} path={path} onOpen={onPicture} />)}
        </div>
      )}
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1.5 -mx-1.5 px-1.5 py-0.5 rounded-md text-xs text-zinc-400 hover:text-zinc-100 transition-colors"
        >
          {open ? tr(lang, "접기", "Show less") : tr(lang, "모두 보기", "Show all")}
        </button>
      )}
    </div>
      {!waiting && <div className="reynr-asked-actions h-7 flex justify-end text-zinc-500">
        <CopyButton text={text} lang={lang} label={tr(lang, "내 글 복사", "Copy message")} />
        {fork && (
          <button
            type="button"
            aria-disabled={"why" in fork}
            onClick={() => "go" in fork && fork.go()}
            className={`reynr-icon-btn text-xs select-none ${"why" in fork ? "opacity-50 cursor-default" : ""}`}
            title={"why" in fork ? fork.why : tr(lang, "이 말을 하기 전까지의 대화로 새 작업을 엽니다. 지금 대화와 파일은 그대로 둡니다", "Opens a new task with the conversation up to here. This one and the files stay as they are")}
          >
            <LineIcon name="branch" />
            {tr(lang, "여기서 갈라 새로 시작", "Fork from here")}
          </button>
        )}
      </div>}
    </div>
  );
}
