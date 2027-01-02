import { focusChoices } from "../lib/useChoiceKeys";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronIcon, LineIcon } from "./Icons";
import { PictureView } from "./PictureView";
import { TaskMeter, TaskPlace, type FolderState } from "./TaskFacts";
import { insertPaths, pathInMessage, takePaths, writeInMessage } from "../lib/drop";
import { openMenuAbove } from "../lib/contextMenu";
import { bestFiles, mentionAt, type Mention } from "../lib/mention";
import { sendWhenReady } from "../lib/refused";
import { noteShown } from "../lib/knownModels";
import { cliState, goToMode, modelName, modeName, modesOf, NEXT_MODE, type CliState } from "../lib/cliState";
import { asDataUrl, keepPictures, pastedPictures, picturesOf, withPictures, type Picture } from "../lib/pictures";
import { MentionList } from "./MentionList";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { renewLabel } from "./RenewDialog";
import { backendMessage } from "../lib/backend";
import { clearPutBack, onlyCommandRuns, stopAgent } from "../lib/stopAgent";
import { isMacOS, isWindows, listProjectFiles, mayBeStarting, oldDaemonMessage, pickPaths, promptSession, readPicture, savePastedPicture, searchProjectFiles, shownModel, writeSession, type AgentStatus, type FileEntry } from "../lib/tauri";
import { canTakeFirst, startScreen } from "../lib/startScreen";
import { useSlashMenu } from "../lib/useSlashMenu";
import { listIsOpen, quietFor, screenLines, suggestionOf, terminalText, type ReplyCli } from "../lib/terminalText";
import { leaveList } from "../lib/commandNotes";
import { SlashList } from "./SlashList";
import { noteSent } from "../lib/undone";

/** How long after the last change of the screen it is still looked at often, and how seldom after that. */
const SETTLED_MS = 4000;
const REST_MS = 10_000;

/** Unsent text of each session, kept while the terminal is shown. */
const drafts = new Map<string, string>();

/** What was written and not sent goes along when a task is opened again under another id. */
/** How long a list may take to go after its last key. */
const LIST_LEAVES_MS = 1000;

export function moveDraft(from: string, to: string): void {
  const text = drafts.get(from);
  drafts.delete(from);
  if (text) drafts.set(to, text);
}
/** Where the cursor was in it. */
const carets = new Map<string, [start: number, end: number]>();

/** Adds to the message, also while the chat is not on the screen. */
export function writeMessage(sessionId: string, text: string): void {
  if (writeInMessage(sessionId, text)) return;
  const before = drafts.get(sessionId) ?? "";
  drafts.set(sessionId, before.trim() ? `${before.trimEnd()}\n${text}` : text);
  carets.delete(sessionId);
}

/** How long a first message waits for its CLI to start. */
const STARTING_MS = 30_000;
/** First messages whose chat was left for the terminal, to sign in there, before they could be sent. */
const waitingFirst = new Set<string>();

export interface ComposerProps {
  lang: UiLanguage;
  /** The CLI has ended, so there is nobody to send to. What was written stays. */
  off: boolean;
  sessionId: string;
  cli: ReplyCli;
  /** Where the agent works. */
  cwd: string;
  /** The name of the project it belongs to. */
  project: string | null;
  git: FolderState | null;
  /** The conversation that the chat shows. */
  conversation: string | null;
  /** What was sent before in this conversation, the last one first. */
  earlier: string[];
  status: AgentStatus;
  /** The messages the agent may be working on, for when it hands one back. */
  asked: string[];
  /** Changes when the keyboard should come here; null while something else is in front. */
  focusRequest: number | null;
  /** Text size against the normal one. */
  scale: number;
  /** Nothing was said yet, so the CLI may still be starting. */
  first: boolean;
  /** `before` is what the terminal showed before it was sent. */
  /** `quiet`: the model button sent it, not the user. */
  onSent: (text: string, before: string[], quiet: boolean) => void;
  /** The command whose list or page is open in the terminal and not here, or "" when it is not known which. */
  openList: string | null;
  /** It may still come here, so that nothing is said about it yet. */
  openListLate: boolean;
  /** The models, over the box. */
  menu: ReactNode;
  /** The model button was pressed, or it could not be opened. */
  onMenu: (asked: boolean) => boolean;
  /** `menu` can be there and hidden, when it was closed before its list came. */
  menuShown: boolean;
  onCloseMenu: () => void;
  /** It was stopped before it began to answer, and the message is in the box again. */
  onTakenBack: (text: string) => void;
  /** Has a waiting message taken up at once. Null when the CLI can't or does not work. */
  onSendNow: (() => void) | null;
  onShowTerminal: () => void;
  onRenew: () => void;
}

/** Types into the agent's own terminal. Never while the CLI asks a question, which Enter would answer. */
export function Composer({
  lang,
  off,
  sessionId,
  cli,
  cwd,
  project,
  git,
  conversation,
  earlier,
  status,
  asked,
  focusRequest,
  scale,
  first,
  onSent,
  openList,
  openListLate,
  menu: modelMenu,
  onMenu,
  menuShown,
  onCloseMenu,
  onTakenBack,
  onSendNow,
  onShowTerminal,
  onRenew,
}: ComposerProps) {
  const [text, setText] = useState(() => drafts.get(sessionId) ?? "");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const change = (value: string) => {
    drafts.set(sessionId, value);
    setText(value);
    setError(null);
    setPast(null);
  };

  const [pictures, setPicturesNow] = useState(() => picturesOf(sessionId));
  const picturesRef = useRef(pictures);
  /** The path of the one that is shown large. */
  const [large, setLarge] = useState<string | null>(null);
  const setPictures = (next: Picture[]) => {
    picturesRef.current = next;
    keepPictures(sessionId, next);
    setPicturesNow(next);
  };
  /** The message with its pictures, as it is sent. The box has the last syllable before React does. */
  const whole = () => withPictures(boxRef.current?.value ?? text, picturesRef.current);
  const paste = async (files: File[]) => {
    for (const file of files) {
      try {
        const url = await asDataUrl(file);
        setPictures([...picturesRef.current, { path: await savePastedPicture(url), url }]);
      } catch (err) {
        setError(String(err));
      }
    }
  };

  /** Files that were dropped or chosen look the same. The CLI gets the file itself, where it is. */
  const showFiles = async (paths: string[], insert: (text: string) => void) => {
    boxRef.current?.focus();
    for (const path of paths) {
      const url = await readPicture(path).catch(() => null);
      if (picturesRef.current.some((p) => p.path === path)) continue;
      // Too large to show, for example. Its path still goes along.
      if (url === null) insert(`${pathInMessage(path, isWindows())} `);
      else setPictures([...picturesRef.current, { path, url }]);
    }
  };

  /** Which of the earlier messages is in the box. */
  const [past, setPast] = useState<number | null>(null);
  const showPast = (at: number) => {
    const next = Math.min(at, earlier.length - 1);
    change(next < 0 ? "" : earlier[next]);
    setPast(next < 0 ? null : next);
  };

  // A new box starts with the cursor in front of the text.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const [start, end] = carets.get(sessionId) ?? [box.value.length, box.value.length];
    box.setSelectionRange(start, end);
    return () => void carets.set(sessionId, [box.selectionStart, box.selectionEnd]);
  }, [sessionId]);
  useEffect(() => {
    if (focusRequest !== null) boxRef.current?.focus();
  }, [focusRequest]);
  useEffect(
    () => {
      const insert = (paths: string) => {
        const box = boxRef.current;
        if (!box) return;
        const before = box.value.slice(0, box.selectionStart);
        const added = before && !/\s$/.test(before) ? ` ${paths}` : paths;
        box.focus();
        box.setRangeText(added, box.selectionStart, box.selectionEnd, "end");
        const caret = box.selectionStart;
        // As if it was typed. React would otherwise not know of it, and take it for no change when the user
        // deletes it again: the box would stay high and the text could come back.
        box.dispatchEvent(new Event("input", { bubbles: true }));
        const written = box.value;
    // What was typed or selected meanwhile has moved it on already.
    requestAnimationFrame(() => box.value === written && box.selectionStart === box.selectionEnd && box.setSelectionRange(caret, caret));
      };
      return takePaths(sessionId, insert, (paths) => void showFiles(paths, insert));
    },
    [sessionId]
  );
  useEffect(() => setError(null), [status]);
  const suggestionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let width = -1;
    const fit = () => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      // What is around it keeps its height meanwhile, or the chat above would move for a moment and stay there.
      const frame = box.parentElement!;
      frame.style.height = `${frame.offsetHeight}px`;
      box.style.height = "auto";
      // A suggestion comes and goes by itself, so a long one must not make the box higher: nobody would make it lower again.
      const hint = box.placeholder;
      if (suggestionRef.current) box.placeholder = "";
      box.style.height = `${box.scrollHeight}px`;
      box.placeholder = hint;
      frame.style.height = "";
    };
    fit();
    // In a narrower or wider box the same text takes other lines.
    let frame = 0;
    const seen = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    seen.observe(box);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text, scale]);

  const [mention, setMention] = useState<Mention | null>(null);
  const [listed, setListed] = useState<{ query: string; files: FileEntry[] } | null>(null);
  // Those of a shorter word are left until the new ones are there, without the ones that no longer fit.
  const files = useMemo(() => mention && listed && (listed.query === mention.query ? listed.files : bestFiles(listed.files, mention.query)), [mention, listed]);
  /** Enter was pressed before the files of this word were there. */
  const picksFirst = useRef(false);
  const [pickedFile, setPickedFile] = useState(0);
  /** The file that the arrows went to. It stays chosen when the files of this word come after that. */
  const chosenFile = useRef<string | null>(null);
  /** The @ whose list was closed with Esc. */
  const leftAt = useRef<number | null>(null);
  const lookForMention = (box: HTMLTextAreaElement) => {
    const found = box.selectionStart === box.selectionEnd ? mentionAt(box.value, box.selectionStart) : null;
    if (!found) leftAt.current = null;
    setMention((was) => (found && found.start === leftAt.current ? null : found && was && was.start === found.start && was.query === found.query ? was : found));
  };
  useEffect(() => {
    picksFirst.current = false;
    chosenFile.current = null;
    if (!mention) return setListed(null);
    let stale = false;
    const name = mention.query.split("/").pop()!;
    const timer = setTimeout(() => {
      void (name ? searchProjectFiles(cwd, name) : listProjectFiles(cwd, mention.query.replace(/\/$/, "") || undefined))
        .catch(() => [])
        .then((found) => {
          if (stale) return;
          const best = bestFiles(found, mention.query);
          setListed({ query: mention.query, files: best });
          setPickedFile(Math.max(0, best.findIndex((f) => f.rel_path === chosenFile.current)));
          if (picksFirst.current && best.length > 0) pickFile(best[0]);
          picksFirst.current = false;
        });
    }, name ? 100 : 0);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [mention, cwd]);
  const pickFile = (file: FileEntry) => {
    const box = boxRef.current;
    const path = pathInMessage(file.rel_path, isWindows());
    if (!box || !mention || path === null) return;
    box.focus();
    box.setRangeText(`${path} `, mention.start, box.selectionStart, "end");
    const caret = box.selectionStart;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    const written = box.value;
    // What was typed or selected meanwhile has moved it on already.
    requestAnimationFrame(() => box.value === written && box.selectionStart === box.selectionEnd && box.setSelectionRange(caret, caret));
    setMention(null);
  };
  const attach = async (folders: boolean) => {
    const paths = await pickPaths(lang, folders).catch(() => []);
    if (paths.length > 0) insertPaths(sessionId, paths);
  };

  const query = /^\/[\w:.-]*$/.test(text) ? text : null;
  /** What was written when its list was closed. Written on, there is a list again, as in the terminal. */
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [picked, setPicked] = useState(0);
  /** The command that the arrows went to. It stays chosen when the list changes under it. */
  const chosenCommand = useRef<string | null>(null);
  useEffect(() => {
    chosenCommand.current = null;
    setPicked(0);
    setClosedAt(null);
  }, [query]);
  // While the message waits to be sent nothing else may go into the box of the CLI, or it would be in its way.
  const asks = query !== null && query !== closedAt && !sending && focusRequest !== null && status !== "blocked";
  const { menu, why, loadMore, takeBack } = useSlashMenu(sessionId, cli, asks ? query : null, status === "working");
  const count = menu?.items.length ?? 0;
  useLayoutEffect(() => {
    if (chosenCommand.current !== null && menu) setPicked(Math.max(0, menu.items.findIndex((i) => i.name === chosenCommand.current)));
  }, [menu]);
  useEffect(() => {
    if (count > 0 && picked >= count - 2) loadMore();
  }, [picked, count, loadMore]);
  const pick = (name: string) => {
    change(`/${name} `);
    boxRef.current?.focus();
  };
  // Enter would answer the question. While it works, the CLI keeps the text for its next step.
  // Before the first message it waits for the answer instead.
  const busy = off || (status === "blocked" && !first);
  const statusRef = useRef(status);
  statusRef.current = status;
  const asksNow = () => statusRef.current === "blocked" || listIsOpen(terminalText(sessionId)) || startScreen(screenLines(sessionId), cli) === "asks";
  const canSend = (text.trim() !== "" || pictures.length > 0) && !busy && !sending;
  const sendingRef = useRef(false);
  const [waits, setWaits] = useState<"start" | "answer" | null>(null);
  /**
   * The first message can be written before the CLI has started, or while it asks something first, such as
   * whether to trust the folder. It is sent as soon as the CLI can take one, and never into the question.
   */
  const untilReady = async (ask: () => Promise<void>, given?: string) => {
    const starting = first || mayBeStarting(sessionId) ? ["reynr:prompt-busy", "reynr:prompt-unknown", "reynr:prompt-shell"].map((code) => backendMessage(lang, code)) : [];
    if (first) starting.push(backendMessage(lang, "reynr:prompt-question"));
    let end = Date.now() + STARTING_MS;
    let seen = 0;
    let boxSince: number | null = null;
    const ready = () => {
      const lines = screenLines(sessionId);
      boxSince = startScreen(lines, cli) === "ready" ? (boxSince ?? Date.now()) : null;
      return canTakeFirst(lines, cli, boxSince === null ? 0 : Date.now() - boxSince);
    };
    try {
      for (;;) {
        if (first && asksNow()) {
          // The user takes as long as they need for the answer.
          end = Date.now() + STARTING_MS;
          seen = 0;
          setWaits("answer");
        } else if (first && (seen = ready() ? seen + 1 : 0) < 2 && Date.now() < end) {
          // Seen twice: a question can follow at once, and what is typed then would answer it.
          if (seen === 0) setWaits("start");
        } else {
          try {
            return await ask();
          } catch (err) {
            if (!starting.includes(String(err)) || Date.now() > end) throw err;
          }
          setWaits("start");
        }
        if (first) waitingFirst.add(sessionId);
        await new Promise((r) => setTimeout(r, 300));
        // The chat goes on with it when it is shown again.
        if (!aliveRef.current) throw null;
        // Taken out of the box, it is not sent any more.
        if (given === undefined && !whole().trim()) throw null;
      }
    } finally {
      if (aliveRef.current) waitingFirst.delete(sessionId);
      setWaits(null);
    }
  };
  /** `given` is a command of the app, such as /model. What the user is writing stays in the box then. */
  const send = async (afterDraft = false, now = false, given?: string) => {
    let question = given ?? whole();
    if (now && !question.trim() && !sendingRef.current) return void onSendNow?.();
    if (!question.trim() || busy || sendingRef.current) return false;
    sendingRef.current = true;
    setSending(true);
    // A message that was stopped before its answer. It must not be sent again in front of this one.
    let back: string | null = null;
    try {
      back = await stoppedRef.current;
      if (back === null && status !== "working" && !first) {
        back = await clearPutBack(sessionId, cli, asked);
        if (back !== null) onTakenBack(back);
      }
      await takeBack();
      const before = screenLines(sessionId);
      await untilReady(() => {
        // It can still be changed while it waits.
        question = given ?? whole();
        return promptSession(sessionId, question, lang, { afterDraft, cli });
      }, given);
      // Its own list opens now. A command that is half written must not be typed into that.
      if (given !== undefined) setClosedAt(query);
      onSent(question.trim(), before, given !== undefined);
      void sendWhenReady(sessionId, cli, question.trim()).catch(() => {});
      noteSent(sessionId, question);
      if (given === undefined) {
        change(back ?? "");
        setPictures([]);
      } else if (back !== null) change([back, boxRef.current?.value].filter(Boolean).join("\n"));
      back = null;
      if (now) onSendNow?.();
      return true;
    } catch (err) {
      if (back !== null) change(`${back}\n${boxRef.current?.value ?? ""}`);
      setError(err === null ? null : String(err));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  // Pressed again too soon, the key would do something else in the CLI, such as quit Copilot.
  const stoppingRef = useRef(false);
  /** While it is being stopped: the message that comes back. */
  const stoppedRef = useRef<Promise<string | null>>(Promise.resolve(null));
  const stop = async () => {
    if (status !== "working" || stoppingRef.current || sendingRef.current) return;
    stoppingRef.current = true;
    const pause = new Promise((r) => setTimeout(r, 1500));
    try {
      const stopped = stopAgent(sessionId, cli, asked);
      stoppedRef.current = stopped.catch(() => null);
      const back = await stopped;
      if (back !== null) {
        onTakenBack(back);
        // Sent meanwhile, the next message puts it into the box itself.
        if (!sendingRef.current) {
          const written = boxRef.current?.value ?? "";
          change(written.trim() ? `${back}\n${written}` : back);
        }
      }
      stoppedRef.current = Promise.resolve(null);
    } catch (err) {
      setError(String(err));
    }
    await pause;
    stoppingRef.current = false;
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const inFront = focusRequest !== null;
  useEffect(() => {
    if (!inFront) return;
    // Also when nothing has the keyboard, as after a click on an answer.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return;
      const chat = boxRef.current?.closest("[data-chat]");
      const at = e.target as Node | null;
      if (at !== document.body && !chat?.contains(at)) return;
      if (document.querySelector(".reynr-overlay")) return;
      // Esc leaves it as in the terminal, also while the agent works.
      if (openListRef.current) return void leaveList(sessionId, cli);
      void stopRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inFront]);
  // Not left to the status: with a command in the background Claude Code says it works on, although it
  // has answered and waits for the next message.
  const [suggested, setSuggestion] = useState<string | null>(null);
  const suggests = (cli === "claude" || cli === "omp") && inFront && text === "" && status !== "blocked";
  useEffect(() => {
    if (!suggests) return setSuggestion(null);
    const look = () => setSuggestion(suggestionOf(sessionId, cli));
    look();
    const timer = setInterval(look, 700);
    return () => clearInterval(timer);
  }, [suggests, sessionId, cli]);
  // Gone together with the first letter: its button takes room, and the height is measured at once.
  const suggestion = suggests ? suggested : null;
  suggestionRef.current = suggestion;
  const takeSuggestion = () => {
    if (!suggestion) return;
    change(suggestion);
    boxRef.current?.focus();
  };

  const [nothingToStop, setNothingToStop] = useState(false);
  const looks = (cli === "claude" || cli === "copilot" || cli === "agy") && inFront && status === "working";
  useEffect(() => {
    if (!looks) return setNothingToStop(false);
    const look = () => setNothingToStop(onlyCommandRuns(terminalText(sessionId), cli));
    look();
    const timer = setInterval(look, 700);
    return () => clearInterval(timer);
  }, [looks, sessionId, cli]);
  const canStop = status === "working" && !nothingToStop && text.trim() === "" && pictures.length === 0 && !sending;

  // With a Korean input method WebKit can report Enter as a key of the input method (229), which
  // looks like finishing a syllable. If it then breaks the line, it was meant to send.
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (waitingFirst.delete(sessionId) && drafts.get(sessionId)?.trim()) void sendRef.current();
  }, [sessionId]);
  const breaksRef = useRef(false);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onBeforeInput = (e: InputEvent) => {
      const lineBreak = e.inputType === "insertLineBreak" || e.inputType === "insertParagraph";
      if (!lineBreak || breaksRef.current || e.isComposing) return;
      e.preventDefault();
      void sendRef.current();
    };
    box.addEventListener("beforeinput", onBeforeInput);
    return () => box.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const [shown, setShown] = useState<CliState>({ model: null, mode: null });
  const [lookAgain, setLookAgain] = useState(0);
  useEffect(() => {
    if (!inFront || off) return;
    let stale = false;
    let lookedAt = 0;
    const look = async () => {
      // A screen that stands still says the same again. Claude Code writes the model down a moment after it drew.
      if (quietFor(sessionId) > SETTLED_MS && Date.now() - lookedAt < REST_MS) return;
      // While a list or a question is open its lines stand where these do.
      if (document.hidden || asksNow()) return;
      lookedAt = Date.now();
      const now = cliState(screenLines(sessionId), cli);
      if (cli === "claude") now.model = (await shownModel(sessionId).catch(() => null)) ?? now.model;
      // Copilot leaves out how much it thinks where it has no room for that.
      const model = (was: CliState) => (now.model !== null && was.model?.startsWith(`${now.model} · `) ? was.model : (now.model ?? was.model));
      noteShown(sessionId, now.model);
      if (!stale) setShown((was) => (was.mode === now.mode && was.model === model(was) ? was : { mode: now.mode, model: model(was) }));
    };
    void look();
    const timer = setInterval(() => void look(), 700);
    const soon = setTimeout(() => void look(), 200);
    return () => {
      stale = true;
      clearInterval(timer);
      clearTimeout(soon);
    };
  }, [inFront, off, sessionId, cli, lookAgain, focusRequest]);
  const nextMode = () => {
    if (asksNow() || busy) return;
    void writeSession(sessionId, NEXT_MODE).catch((err) => setError(String(err)));
    setLookAgain((n) => n + 1);
    boxRef.current?.focus();
  };

  /** Modes this CLI came round without. */
  const [missing, setMissing] = useState<string[]>([]);
  const takeMode = async (target: string) => {
    if (asksNow() || busy) return;
    const went = await goToMode(target, {
      mode: () => cliState(screenLines(sessionId), cli).mode,
      next: () => writeSession(sessionId, NEXT_MODE),
      asks: asksNow,
    }).catch(() => null);
    if (!aliveRef.current) return;
    if (went === "missing") {
      setMissing((all) => [...all, target]);
      setError(tr(lang, `지금은 쓸 수 없는 모드입니다: ${modeName(lang, target)}`, `This mode is not available now: ${modeName(lang, target)}`));
    } else if (went === null && !asksNow()) setError(tr(lang, "모드를 바꾸지 못했습니다. 터미널에서 확인해 주세요", "The mode could not be changed. Look in the terminal"));
    setLookAgain((n) => n + 1);
  };
  const openModels = () => {
    if (!onMenu(true)) return;
    const openIt = async () => {
      // Pressed again right after it was closed, the terminal still shows the list for a moment.
      for (const end = Date.now() + LIST_LEAVES_MS; listIsOpen(terminalText(sessionId)) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 30));
      if (!(await send(false, false, "/model"))) onMenu(false);
    };
    void openIt();
  };
  // A list that was just closed counts as open for a moment more.
  const [stuckList, setStuckList] = useState(false);
  useEffect(() => {
    setStuckList(false);
    if (openList === null) return;
    const timer = setTimeout(() => setStuckList(true), openListLate ? 2500 : 150);
    return () => clearTimeout(timer);
  }, [openList, openListLate]);
  const openListRef = useRef(false);
  openListRef.current = openList !== null && stuckList;

  const hint =
    error ??
    (waits === "answer" ? tr(lang, "위 질문에 답하면 이 글을 보냅니다", "This is sent once you have answered the question above") : null) ??
    (waits ? tr(lang, "AI가 시작하는 중입니다. 준비되면 보냅니다", "The agent is starting. This is sent when it is ready") : null) ??
    (text.trim() && busy && !off ? tr(lang, "에이전트의 확인 질문에 먼저 답해 주세요", "Answer the agent's question first") : null) ??
    (why && !menu
      ? {
          draft: tr(lang, "터미널에 쓰다 만 글이 있어 명령 목록을 볼 수 없습니다", "The commands can't be listed while there is unsent text in the terminal"),
          question: tr(lang, "터미널에 질문이나 목록이 열려 있어 명령 목록을 볼 수 없습니다", "The commands can't be listed while a question or a list is open in the terminal"),
          unread: tr(lang, "명령 목록을 읽지 못했습니다. 명령을 알면 그대로 보내도 됩니다", "The commands couldn't be read. You can still send one you know"),
        }[why]
      : null);

  return (
    <div className="shrink-0 px-7 pt-2 pb-1">
      <div className="@container max-w-[720px] mx-auto">
        {openList !== null && stuckList && (
          <div role="status" data-open-in-terminal className="mb-2 px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-zinc-800 text-[13px] text-zinc-200">
            <span className="min-w-0 flex-1">
              {openList && openListLate
                ? tr(lang, `터미널에 ${openList} 목록이 열렸습니다. 터미널에서 골라 주세요.`, `The list of ${openList} is open in the terminal. Choose there.`)
                : openList
                ? tr(lang, `터미널에 ${openList} 화면이 열렸습니다. 이 명령은 터미널에서 씁니다.`, `${openList} is open in the terminal. Use it there.`)
                : tr(lang, "터미널에 다른 화면이 열려 있습니다. 터미널에서 써 주세요.", "Another page is open in the terminal. Use it there.")}
            </span>
            <span className="flex gap-1.5">
              <button type="button" onClick={() => void leaveList(sessionId, cli)} className="reynr-btn reynr-btn-small">
                {tr(lang, "닫기", "Close")}
              </button>
              <button type="button" onClick={onShowTerminal} className="reynr-btn-primary reynr-btn-small">
                {tr(lang, "터미널 열기", "Open the terminal")}
              </button>
            </span>
          </div>
        )}
        {hint && (
          <p role="status" className={`mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${error ? "text-amber-300" : "text-zinc-400"}`}>
            <span className="min-w-0">{hint}</span>
            {error === oldDaemonMessage(lang) && (
              <button type="button" onClick={onRenew} className="reynr-btn-soft reynr-btn-small shrink-0">
                {renewLabel(lang)}
              </button>
            )}
            {error === backendMessage(lang, "reynr:prompt-draft") && (
              <button type="button" onClick={() => void send(true)} className="shrink-0 text-zinc-200 hover:underline">
                {tr(lang, "이어서 보내기", "Send both")}
              </button>
            )}
            {(error || (status === "blocked" && !waits)) && error !== oldDaemonMessage(lang) && (
              <button type="button" onClick={onShowTerminal} className="shrink-0 text-zinc-200 hover:underline">
                {tr(lang, "터미널로 가기", "Go to the terminal")}
              </button>
            )}
          </p>
        )}
        {past !== null && !hint && (
          <p role="status" className="mb-1.5 text-xs text-zinc-400">
            {tr(lang, `전에 보낸 글 ${past + 1} / ${earlier.length}. ↑ ↓로 고르고, Esc를 누르면 비웁니다`, `Earlier message ${past + 1} of ${earlier.length}. ↑ ↓ to choose, Esc to clear`)}
          </p>
        )}
        <div className="relative">
          {mention && files && (files.length > 0 || listed?.query === mention.query) && !menu && <MentionList lang={lang} files={files} query={mention.query} picked={Math.min(pickedFile, files.length - 1)} onPick={pickFile} />}
          {modelMenu}
          {menu && <SlashList lang={lang} menu={menu} written={query?.slice(1) ?? ""} picked={Math.min(picked, count - 1)} onPick={pick} onEnd={loadMore} />}
        <div className={`reynr-composer flex flex-col gap-1 px-2 py-2 ${off ? "opacity-50" : ""}`}>
          {pictures.length > 0 && (
            <ul aria-label={tr(lang, "넣은 그림", "Pictures")} className="flex flex-wrap gap-2.5 px-2 pt-1.5 pb-1">
              {pictures.map((p, i) => (
                <li key={p.path} className="relative">
                  <button type="button" onClick={() => setLarge(p.path)} aria-label={tr(lang, `그림 ${i + 1} 크게 보기`, `View picture ${i + 1}`)} title={tr(lang, "크게 보기", "View")} className="block cursor-zoom-in">
                    <img src={p.url} alt={tr(lang, `그림 ${i + 1}`, `Picture ${i + 1}`)} className="h-[68px] w-[104px] object-cover rounded-[10px] border border-zinc-700 hover:border-zinc-500 bg-zinc-900" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPictures(pictures.filter((other) => other !== p));
                      boxRef.current?.focus();
                    }}
                    aria-label={tr(lang, `그림 ${i + 1} 빼기`, `Remove picture ${i + 1}`)}
                    title={tr(lang, "빼기", "Remove")}
                    className="absolute -top-2 -right-2 w-5 h-5 grid place-items-center rounded-full bg-zinc-100 text-zinc-950 hover:bg-zinc-300"
                  >
                    <LineIcon name="close" className="w-2.5 h-2.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {large && (
            <PictureView
              lang={lang}
              path={large}
              onClose={() => {
                setLarge(null);
                boxRef.current?.focus();
              }}
            />
          )}
          <textarea
            ref={boxRef}
            rows={1}
            disabled={off}
            value={text}
            onChange={(e) => {
              change(e.target.value);
              lookForMention(e.target);
            }}
            onSelect={(e) => lookForMention(e.currentTarget)}
            onBlur={() => setMention(null)}
            onPaste={(e) => {
              const found = pastedPictures(e.clipboardData);
              // Text that was copied together with a picture of it, as from a table, is pasted as text.
              if (found.length === 0 || e.clipboardData.getData("text/plain")) return;
              e.preventDefault();
              void paste(found);
            }}
            onKeyDown={(e) => {
              // The same keys as in the terminal: Shift or Option breaks the line, Ctrl sends at once.
              breaksRef.current = e.shiftKey || e.altKey;
              // This Enter may only complete a syllable; see onBeforeInput for when it does more.
              const composing = e.nativeEvent.isComposing || e.keyCode === 229;
              // As in the terminal. While something is asked it goes to the choices, as Tab does anywhere.
              if (e.key === "Tab" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !composing && !asksNow() && !busy) {
                e.preventDefault();
                return nextMode();
              }
              // Claude Code and omp take their suggestion with either key.
              const takes = e.key === "Tab" || (e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey && !e.altKey);
              if (takes && suggestion && e.currentTarget.value === "" && !e.shiftKey && !composing) {
                e.preventDefault();
                return takeSuggestion();
              }
              if (menu && !composing) {
                const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                const chosen = menu.items[Math.min(picked, count - 1)].name;
                // Written in full it is sent, as in the terminal.
                const fills = (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && `/${chosen}` !== query) || (e.key === "Tab" && !e.shiftKey);
                if (step || e.key === "Escape" || fills) {
                  e.preventDefault();
                  if (step) {
                    const next = Math.max(0, Math.min(Math.min(picked, count - 1) + step, count - 1));
                    chosenCommand.current = menu.items[next].name;
                    setPicked(next);
                  }
                  else if (e.key === "Escape") setClosedAt(query);
                  else pick(chosen);
                  return;
                }
              }
              if (mention && listed?.query !== mention.query && chosenFile.current === null && !menu && e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !composing) {
                picksFirst.current = true;
                return e.preventDefault();
              }
              if (mention && files && !menu && !composing) {
                const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                const fills = files.length > 0 && ((e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey) || (e.key === "Tab" && !e.shiftKey));
                if ((step && files.length > 0) || e.key === "Escape" || fills) {
                  e.preventDefault();
                  if (step) {
                    const next = Math.max(0, Math.min(Math.min(pickedFile, files.length - 1) + step, files.length - 1));
                    chosenFile.current = files[next].rel_path;
                    setPickedFile(next);
                  }
                  else if (fills) pickFile(files[Math.min(pickedFile, files.length - 1)]);
                  else {
                    leftAt.current = mention.start;
                    setMention(null);
                  }
                  return;
                }
              }
              // Nothing is written yet: the arrows go to the choices above the box.
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.currentTarget.value === "" && !composing && focusChoices(e.currentTarget, e.key)) return e.preventDefault();
              const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !composing;
              if (plain && e.key === "ArrowUp" && (past !== null || e.currentTarget.value === "") && earlier.length > 0) {
                e.preventDefault();
                return showPast(past === null ? 0 : past + 1);
              }
              if (plain && past !== null && (e.key === "ArrowDown" || e.key === "Escape")) {
                e.preventDefault();
                return showPast(e.key === "Escape" ? -1 : past - 1);
              }
              if (e.key !== "Enter" || e.shiftKey || composing) return;
              e.preventDefault();
              // Not every web view breaks the line by itself. This way it can also be undone.
              if (e.altKey) document.execCommand("insertText", false, "\n");
              else void send(false, e.ctrlKey);
            }}
            aria-label={tr(lang, "지시 입력", "Your message")}
            placeholder={off ? tr(lang, "이어서 하기를 누르면 다시 쓸 수 있습니다", "Press Go on to write again") : suggestion ?? tr(lang, "시킬 일이나 질문을 쓰세요", "Write a task or a question")}
            title={tr(lang, isMacOS() ? "Enter로 보내기, Shift+Enter나 Option+Enter로 줄바꿈" : "Enter로 보내기, Shift+Enter나 Alt+Enter로 줄바꿈", isMacOS() ? "Enter to send, Shift+Enter or Option+Enter for a new line" : "Enter to send, Shift+Enter or Alt+Enter for a new line")}
            className="w-full shrink-0 max-h-48 px-2 py-1 resize-none bg-transparent reynr-chat-text leading-relaxed text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) =>
              openMenuAbove(e.currentTarget, [
                { label: tr(lang, "파일이나 그림 고르기", "Choose files or pictures"), onSelect: () => void attach(false) },
                { label: tr(lang, "폴더 고르기", "Choose folders"), onSelect: () => void attach(true) },
              ])
            }
            disabled={off}
            className="reynr-icon-btn"
            aria-label={tr(lang, "첨부", "Attach")}
            title={tr(lang, "파일, 그림, 폴더 첨부", "Attach files, pictures or folders")}
          >
            <LineIcon name="plus" />
          </button>
          {shown.model && (
            <button
              type="button"
              data-menu-button
              onClick={() => (menuShown ? onCloseMenu() : openModels())}
              aria-haspopup="menu"
              aria-expanded={menuShown}
              data-on={menuShown}
              disabled={!modelMenu && (off || busy || sending)}
              className="reynr-icon-btn min-w-0"
              title={tr(lang, `모델: ${shown.model}. 누르면 바꿀 수 있습니다`, `Model: ${shown.model}. Press to change it`)}
            >
              <span className="truncate">{modelName(lang, shown.model)}</span>
              <ChevronIcon open className="w-2.5 h-2.5 shrink-0" />
            </button>
          )}
          {shown.mode && (
            <button
              type="button"
              onClick={(e) =>
                openMenuAbove(
                  e.currentTarget,
                  modesOf(cli, shown.mode!)
                    .filter((m) => !missing.includes(m))
                    .map((m) => ({ label: modeName(lang, m), checked: m.toLowerCase() === shown.mode!.toLowerCase(), onSelect: () => void takeMode(m) }))
                )
              }
              aria-haspopup="menu"
              disabled={off || busy}
              className="reynr-icon-btn min-w-0"
              title={tr(lang, `권한 모드: ${shown.mode}. 누르면 고를 수 있고, Shift+Tab을 치면 다음 모드로 바뀝니다`, `Mode: ${shown.mode}. Press to choose one, or Shift+Tab for the next`)}
            >
              <span className="truncate">{modeName(lang, shown.mode)}</span>
              <ChevronIcon open className="w-2.5 h-2.5 shrink-0" />
            </button>
          )}
          <TaskPlace lang={lang} cwd={cwd} project={project} known={git} status={status} front={inFront} />
          <TaskMeter lang={lang} sessionId={sessionId} cli={cli} cwd={cwd} conversation={conversation} status={status} front={inFront} />
          {suggestion && (
            <button
              type="button"
              onClick={takeSuggestion}
              aria-label={tr(lang, "Tab으로 채우기", "Tab to use")}
              title={tr(lang, "AI가 제안한 다음 말입니다. 누르면 입력칸에 채웁니다", "The agent's suggestion for your next message. Press to fill it in")}
              className="reynr-btn-soft reynr-btn-small shrink-0 self-center"
            >
              <span className="@max-[420px]:hidden">{tr(lang, "Tab으로 채우기", "Tab to use")}</span>
              <span aria-hidden className="hidden @max-[420px]:inline">Tab</span>
            </button>
          )}
          <button
            type="button"
            disabled={!canSend && !canStop}
            onClick={() => void (canStop ? stop() : send())}
            aria-label={canStop ? tr(lang, "중단", "Stop") : tr(lang, "보내기", "Send")}
            title={canStop ? tr(lang, "중단 (Esc)", "Stop (Esc)") : tr(lang, "보내기 (Enter)", "Send (Enter)")}
            className="reynr-btn-primary !h-8 !w-8 !px-0 !rounded-[10px]"
          >
            <LineIcon name={canStop ? "stop" : "arrowUp"} />
          </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
