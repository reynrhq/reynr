import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronIcon, LineIcon } from "./Icons";
import { findLevels, foldOf, isPartOf, isUnset, levelOf, markItem, PAGE, pageOf, setLevel, setScale, takeItem, toggleFold, trustedFolder, markInWhole, readWhole, pageAfterMark, turnPage, type CliList, type ListKey } from "../lib/cliList";
import { closeList, escKey, leaveList } from "../lib/commandNotes";
import { levelName } from "../lib/cliState";
import { keepLevels, keepList, knownFor, knownLevels, knownList, noteUsed } from "../lib/knownModels";
import { tr } from "../lib/i18n";
import type { ListAction } from "../lib/listHints";
import type { UiLanguage } from "../lib/settings";
import { writeSession } from "../lib/tauri";
import { arrowKey, terminalText, type ReplyCli } from "../lib/terminalText";
import { useChoiceKeys } from "../lib/useChoiceKeys";
import { isStartQuestion } from "../lib/useCliList";

/** A press this soon after the list appeared was meant for what was there before. */
const SETTLE_MS = 400;
/** Nobody can have read a new page and chosen from it sooner. */
const TURNED_MS = 250;

const TITLES: Record<string, string> = {
  "Select model": "모델 고르기",
  "Select Model and Effort": "모델 고르기",
  "New models": "모델 고르기",
  Models: "모델 고르기",
  Effort: "생각 깊이",
  "Resume session": "이어서 할 대화",
  "Resume a previous session": "이어서 할 대화",
  "Resume Session (current folder)": "이어서 할 대화",
  "Resume Session (all projects)": "이어서 할 대화",
  "Working directory · resume": "어느 폴더에서 이어 할까요?",
  "Remote Control": "원격 연결이 켜져 있습니다",
};
const REMOTE_KO: Record<string, string> = { "Disconnect this session": "이 대화의 연결 끊기", "Show QR code": "QR 코드 보기", "Scan with your phone to open this session": "휴대폰으로 찍으면 이 대화가 열립니다. 코드는 터미널에 나옵니다", Continue: "그대로 두기" };
const STEPS: Record<string, string> = { low: "낮음", medium: "보통", high: "높음", xhigh: "더 높음", max: "최대" };

/** What fits beside a model: its version or its price. All of it is in the hint. */
const shortNote = (note: string): string => {
  const now = /\(currently ([^)]+)\)/.exec(note)?.[1];
  const first = now ?? note.split(/ · |\s{3,}/)[0];
  const short = first.replace(/\s*◫.*$/, "").replace(/\s+(?:none|minimal|low|medium|high|extra high|xhigh|max)$/i, "");
  return short.length <= 22 && !/long_context/.test(short) ? short : "";
};

/** The models whose levels were looked at since the app was started. A CLI can get others with an update. */
const levelsSeen = new Set<string>();

/** All models of a CLI, once they were read since the app was started. */
const wholeLists = new Map<string, CliList>();

/** Stands for the list that is on its way. */
export const NO_LIST: CliList = {
  kind: "list", title: "", about: "", items: [], current: -1, above: false, below: false, scale: null, adjust: null,
  keys: { enter: false, session: false, save: false }, actions: [], terminalOnly: [],
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The list or page a CLI opened after a command, or the question before it starts, to be used here. */
export function ListCard({
  lang,
  sessionId,
  cli,
  list,
  read,
  command,
  menu = false,
  waiting = false,
  closed = false,
  onClose,
  closer,
  onShowTerminal,
  onDone,
}: {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  list: CliList;
  read: () => CliList | null;
  command: string | null;
  /** The models, as a menu over the message box: one press chooses and saves. */
  menu?: boolean;
  /** The menu was asked for and the CLI has not opened its list yet. */
  waiting?: boolean;
  /** The menu was closed before the list was there. It is closed in the terminal when it comes. */
  closed?: boolean;
  /** The menu is done or was closed. `early`: its list is still on the way. */
  onClose?: (early: boolean) => void;
  /** Closes the menu, for the button that opened it. */
  closer?: { current: () => void };
  onShowTerminal: () => void;
  /** The keyboard goes back to the message box. */
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const shownAt = useRef(0);
  const turnedAt = useRef(0);
  /** A press that was meant for what stood here must not take what came in its place. */
  const justTurned = () => Date.now() - turnedAt.current < TURNED_MS;
  const cardRef = useRef<HTMLElement | null>(null);
  /** What still goes through the list when it is closed must not press another key: in its empty box Claude Code leaves the conversation at ←. */
  const openings = useRef(0);
  const start = isStartQuestion(list);
  const titleBefore = useRef(list.title);
  useEffect(() => {
    // In the menu the models were there before the terminal had them, and what is pressed is taken by its name.
    shownAt.current = menu && titleBefore.current === "" ? 0 : Date.now();
    titleBefore.current = list.title;
    setFailed(false);
  }, [list.title, list.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nine are shown at a time, as many as have a number key. The terminal can show more or fewer.
  const labels = (l: CliList | null) => l?.items.map((i) => i.label).join("\n") ?? "";
  const [page, setPage] = useState<{ labels: string; start: number; mark: number } | null>(null);
  /** What was there while a page is turned, so that the steps to it are not seen. */
  const [held, setHeld] = useState<{ list: CliList; start: number } | null>(null);
  const placed = page?.labels === labels(list) ? page : null;
  // omp asks for a provider first. All of them are one of its choices.
  const all = menu && cli === "omp" && list.items[0]?.label === "✦ Roles" ? list.items.findIndex((i) => /All models$/.test(i.label)) : -1;
  // It lists search engines and voices as well. Its next kind after all of them is the models to talk to.
  const [kindSet, setKindSet] = useState(false);
  const mixed = menu && !waiting && cli === "omp" && all < 0 && !kindSet && list.items.length > 0 && /Kind:\s+◀ all ▶/.test(terminalText(sessionId));
  /** The models can't be chosen in the terminal yet. What is pressed now is taken once they can. */
  const early = menu && (waiting || all >= 0 || mixed);
  const last = early ? knownList(cli) : undefined;
  const kept = last && knownFor(last, sessionId, PAGE);
  // The terminal may show only some of the models at a time. All of them are read once and then shown together.
  // Turning a page would move the mark to another model, which looks as if that one was chosen.
  const models = (menu || cli !== "omp") && !early && list.items.length > 0 && TITLES[list.title] === TITLES["Select model"];
  // Copilot does not say whether there are more.
  const entire = models && (cli === "copilot" || (cli !== "omp" && (list.above || list.below)));
  const full = models && !entire && cli !== "omp" ? { ...list, whole: true as const } : null;
  const wholeNow = entire ? wholeLists.get(cli) : undefined;
  const whole = wholeNow && isPartOf(list, wholeNow)
    ? {
        ...list,
        items: wholeNow.items.map((w) => list.items.find((i) => i.label === w.label) ?? { ...w, used: w.used && !list.items.some((i) => i.used) }),
        current: wholeNow.items.findIndex((w) => w.label === list.items[list.current]?.label),
        above: false,
        below: false,
        whole: true as const,
      }
    : null;
  /** All of the models were looked for. Only when that did not work they are shown page by page. */
  const [tried, setTried] = useState(false);
  // Until all of them were read the ones from before stay, so that none goes away and comes back.
  // Claude Code shows all of them for a moment, before it needs a line for how much the model thinks.
  const [firstFull, setFirstFull] = useState<CliList | null>(null);
  if (full && !firstFull) setFirstFull(full);
  const before = entire && !whole && !tried ? knownList(cli) : undefined;
  const gathering =
    entire && !whole && !tried
      ? before?.list.whole && isPartOf(list, before.list)
        ? knownFor(before, sessionId, PAGE).list
        : firstFull && isPartOf(list, firstFull)
          ? firstFull
          : null
      : null;
  const view = kept?.list ?? held?.list ?? whole ?? gathering ?? full ?? list;
  const start9 = view.whole ? 0 : kept?.start ?? held?.start ?? placed?.start ?? pageOf(list);
  /** What was pressed in the menu, shown at once. `todo`: the terminal has not been told yet. */
  const [picked, setPicked] = useState<{ label?: string; level?: string; todo: boolean } | null>(null);
  // Copilot does not say where its list ends, so an end is where going on shows nothing new. It opens at the top.
  const opened = () => ({ up: cli === "copilot" && list.current === 0 ? labels(list) : null, down: null as string | null });
  const [ends, setEnds] = useState(opened);
  const [wasWaiting, setWasWaiting] = useState(waiting);
  if (wasWaiting !== waiting) {
    setWasWaiting(waiting);
    if (!waiting) setEnds(opened());
  }
  const goesOn = (direction: "up" | "down") =>
    view.whole || (entire && !tried)
      ? false
      : list.kind !== "list"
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
      const page = pageAfterMark(next, mark, marks ? read() : null, direction);
      if (next.end) setEnds((now) => ({ ...now, [direction]: labels(page.list) }));
      setPage({ labels: labels(page.list), start: page.start, mark: page.mark });
      // The card gets what the terminal shows a moment later.
      for (let i = 0; i < 20 && labels(listRef.current) !== labels(page.list); i++) await new Promise((r) => setTimeout(r, 50));
      return true;
    } finally {
      setHeld(null);
      countFromSeen();
    }
  };
  /** Counted from when the new page can be seen. On a slow computer that is a good while later. */
  const countFromSeen = () => {
    turnedAt.current = Infinity;
    const seen = () => (turnedAt.current = Date.now());
    const late = setTimeout(seen, 1500);
    requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(late), seen())));
  };
  // The card can get the next choices only after the page was turned, when the computer is busy.
  const standing = `${start9}\n${labels(view)}`;
  const stood = useRef(standing);
  useLayoutEffect(() => {
    if (stood.current === standing) return;
    stood.current = standing;
    if (!menu) countFromSeen();
  }, [standing]); // eslint-disable-line react-hooks/exhaustive-deps

  const opening = openings.current;
  const terminal = {
    read,
    press: async (key: ListKey, times = 1) => {
      if (opening !== openings.current) throw new Error("closed");
      await writeSession(
        sessionId,
        (key === "up" || key === "down"
          ? arrowKey(sessionId, key)
          : key === "left" || key === "right"
            ? arrowKey(sessionId, "up").replace("A", key === "right" ? "C" : "D")
            : { enter: "\r", session: "s", pageUp: "\x1b[5~", pageDown: "\x1b[6~" }[key]
        ).repeat(times)
      );
    },
    // Copilot draws its list anew for each step. No two models have the same name, as conversations can.
    strides: cli === "copilot" && list.title === "Select model",
  };
  const act = async (what: () => Promise<boolean>, ends: boolean) => {
    if (busy || early || Date.now() - shownAt.current < SETTLE_MS) return void setPicked(null);
    setBusy(true);
    setFailed(false);
    if (menu) setHeld({ list: view, start: start9 });
    // The mark goes through the list while all of it is read, so nothing is pressed meanwhile.
    else await stopLooking();
    const done = await what().catch(() => false);
    setFailed(!done);
    // The terminal changes a moment after the key.
    if (!done || !ends || start) await sleep(done && ends ? 700 : 100);
    else
      for (let closed = 0, i = 0; closed < 4 && i < 24; i++) {
        await sleep(30);
        const now = read();
        closed = now ? 0 : closed + 1;
        if (now && (now.title !== list.title || now.kind !== list.kind)) break;
      }
    if (menu) setHeld(null);
    setPicked(null);
    setBusy(false);
    // The chat sees a moment later that it is closed.
    if (menu && done && ends && !read()) onClose?.(false);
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
  const leave = (first = 400) => leaveList(sessionId, cli, first);
  const close = () => {
    if (closed) return;
    // Esc now would come between the command and its Enter.
    if (!early) {
      openings.current++;
      closeList(sessionId, cli);
      if (cli === "omp") void leave();
    }
    if (menu) onClose?.(early);
    onDone();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  if (closer) closer.current = close;
  useEffect(() => {
    if (start || closed) return;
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
  }, [start, closed]);

  // --- As a menu ---
  const [onlyHere, setOnlyHere] = useState(false);
  // It is about the model in use, so not while the mark is on another one after a page was turned.
  const ofUsed = view.items.length === 0 || view.items[view.current]?.used === true;
  const level = menu && ofUsed ? levelOf(view) : null;
  const levelKey = `${cli}\n${view.items[view.current]?.label ?? view.title}`;
  const [found, setFound] = useState(0);
  // With Fusion Copilot can open its list with the mark on that. How much a model thinks can be changed only where the mark is.
  const usedAt = view.items.findIndex((i) => i.used);
  const wentToUsed = useRef(false);
  const [went, setWent] = useState(0);
  const gone = useRef(false);
  const walked = useRef(false);
  const unread = entire && !whole && !walked.current;
  /** In a whole list the terminal may not show the choice now. */
  /** The list in the terminal can have moved since this was drawn, so the choice is looked for by its name. */
  const markNamed = (i: number) => {
    const now = view === list ? list : listRef.current;
    const there = view === list ? i : now.items.findIndex((item) => item.label === view.items[i].label);
    return there < 0 ? Promise.resolve(false) : markItem(now, there, terminal);
  };
  const mark = (i: number) => {
    // It may have been read since this was drawn.
    const all = (entire && wholeLists.get(cli)) || (view.whole && view !== full ? view : null);
    const at = all?.items.findIndex((item) => item.label === view.items[i].label) ?? -1;
    return all && at >= 0 ? markInWhole(all, at, terminal) : markNamed(i);
  };
  const toUsed = !unread && menu && cli === "copilot" && !page && usedAt >= 0 && !ofUsed;
  /** While the levels are looked for, what was set stays shown. */
  const [setBefore, setSetBefore] = useState<string | null>(null);
  const looking = useRef<{ stop: boolean; done: Promise<unknown> } | null>(null);
  const stopLooking = async () => {
    if (looking.current) looking.current.stop = true;
    await looking.current?.done;
  };
  useEffect(() => {
    if (early || closed || picked || looking.current || busy) return;
    const now = { stop: false, done: Promise.resolve() as Promise<unknown> };
    if (unread) {
      walked.current = true;
      looking.current = now;
      // What was there last time stays shown meanwhile.
      const last = knownList(cli);
      setHeld({ list: last?.list.whole && isPartOf(list, last.list) ? knownFor(last, sessionId, PAGE).list : gathering ?? list, start: start9 });
      now.done = readWhole(terminal, () => gone.current)
        .then(async (all) => {
          if (!all) return;
          wholeLists.set(cli, all);
          // The mark is back on the model in use, and the screen is read a moment later.
          for (let i = 0; i < 12 && !listRef.current.items[listRef.current.current]?.used; i++) await sleep(30);
        })
        .catch(() => {})
        .finally(() => {
          looking.current = null;
          setHeld(null);
          setTried(true);
          setWent((n) => n + 1);
        });
      return;
    }
    if (toUsed && !wentToUsed.current) {
      wentToUsed.current = true;
      looking.current = now;
      now.done = mark(usedAt)
        .catch(() => false)
        .finally(() => {
          looking.current = null;
          setWent((n) => n + 1);
        });
      return;
    }
    if (level === null || levelsSeen.has(levelKey)) return;
    looking.current = now;
    setSetBefore(level);
    now.done = findLevels(terminal, () => now.stop)
      .then((found) => {
        if (!found) return;
        levelsSeen.add(levelKey);
        keepLevels(levelKey, found);
      })
      .catch(() => {})
      .finally(() => {
        looking.current = null;
        setFound((n) => n + 1);
        // The screen is read a moment later.
        setTimeout(() => !looking.current && setSetBefore(null), 400);
      });
  }, [early, picked === null, level === null, levelKey, busy, toUsed, unread, went, unread && found]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (looking.current) looking.current.stop = true;
    };
  }, []);
  const commit = async () => {
    await terminal.press(onlyHere && read()?.keys.session ? "session" : "enter");
    return cli !== "omp" || leave(700);
  };
  /** In the menu a model of omp is for everything that has no model of its own. The other roles are in the list of /model. */
  const forAll = async () => {
    await terminal.press("enter");
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const now = read();
      const at = now?.scale?.steps.indexOf("default") ?? -1;
      if (now && at >= 0) return (await setScale(now, at, terminal)) && (await assign());
    }
    return false;
  };
  /** The line itself goes, as nothing is left to do with it, and the keyboard goes on with the first of them. */
  const [turnedFold, setTurnedFold] = useState(false);
  /** Until the card has what the terminal shows, so that no mark on its way is seen. */
  const settled = async (now: CliList | null) => {
    const place = (l: CliList) => `${l.items[l.current]?.label}\n${labels(l)}`;
    for (let n = 0; now && n < 40 && place(listRef.current) !== place(now); n++) await sleep(50);
  };
  const turnFold = (i: number) => {
    // In the menu this is done for every press.
    if (!menu && !busy) setHeld({ list: view, start: start9 });
    return act(async () => {
      await stopLooking();
      if (!(await mark(i)) || !(await toggleFold(terminal))) return false;
      // It is another list now: all of it is read again where the terminal can't show it at once.
      wholeLists.delete(cli);
      walked.current = false;
      setFirstFull(null);
      setTried(false);
      setPage(null);
      setTurnedFold(true);
      turnedAt.current = Date.now();
      await settled(read());
      return true;
    }, false).finally(() => !menu && setHeld(null));
  };
  const take = (i: number) => {
    if (justTurned() || busy) return;
    if (!early && foldOf(view.items[i])) return turnFold(i);
    setPicked({ label: view.items[i].label, todo: early });
    if (early) return;
    return act(async () => {
      await stopLooking();
      const done = (await mark(i)) && (await (cli === "omp" ? forAll() : commit()));
      // Copilot puts the chosen one first the next time, so all of them are read again then.
      if (done) wholeLists.delete(cli);
      if (done && isModels) {
        const now = { ...view, current: i, items: view.items.map((item, n) => ({ ...item, used: n === i })) };
        keepList(cli, now, start9);
        noteUsed(sessionId, now);
      }
      return done;
    }, true);
  };
  const takeLevel = (to: string) => {
    if (busy) return;
    setPicked({ level: to, todo: early });
    if (early) return;
    return act(async () => {
      await stopLooking();
      // It is for the model in use, not for one the mark went past.
      const used = view.items.findIndex((item) => item.used);
      if (view.items.length > 0 && (used < 0 || !(await mark(used)))) return false;
      return (await setLevel(to, terminal)) && (await commit());
    }, true);
  };
  const isModels = list.items.length > 0 && TITLES[list.title] === TITLES["Select model"];
  useEffect(() => {
    if (!menu || early || busy || looking.current || !isModels || unread || (entire && !whole && !tried)) return;
    // A part of them must not take the place of all.
    if (entire && !whole && knownList(cli)?.list.whole) return;
    keepList(cli, view, start9);
    noteUsed(sessionId, view);
  }, [list, start9, early, busy, found, went, tried]); // eslint-disable-line react-hooks/exhaustive-deps
  // What was pressed or closed before the list was there.
  useEffect(() => {
    if (!menu || early || busy) return;
    if (closed) {
      closeList(sessionId, cli);
      if (cli === "omp") void leave();
      return onClose?.(false);
    }
    if (!picked?.todo) return;
    const at = picked.label === undefined ? -1 : view.items.findIndex((i) => i.label === picked.label);
    shownAt.current = 0;
    if (at >= 0) void take(at);
    else if (picked.level !== undefined && level !== null) void takeLevel(picked.level);
    // It is not in what the CLI lists now, so nothing is chosen in its place.
    else setPicked(null);
  }, [early]); // eslint-disable-line react-hooks/exhaustive-deps
  const takeStep = (i: number) => act(async () => (await setScale(list, i, terminal)) && (cli === "omp" ? await assign() : await commit()), true);
  const skipped = useRef(false);
  useEffect(() => {
    if (all < 0 || skipped.current) return;
    skipped.current = true;
    void markItem(list, all, terminal).then((there) => (there ? terminal.press("enter") : undefined));
  }, [all]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!mixed) return;
    void writeSession(sessionId, "\x1b[1;3C").catch(() => {});
    // When it does not follow, all of them are shown.
    const timer = setTimeout(() => setKindSet(true), 1500);
    return () => clearTimeout(timer);
  }, [mixed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!menu) return;
    cardRef.current?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      const at = e.target as Element;
      // The button of the menu closes it itself. Otherwise the same press would open it again.
      if (!cardRef.current?.contains(at) && !at.closest?.("[data-menu-button]")) closeRef.current();
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [menu]);

  // Where the choice is saved by a button, a press on it only marks it.
  // Not every model of Copilot has levels, and the button to save must not come and go with the mark.
  // Claude Code says so only while its mark is on a model, and not as it passes the line before the older ones.
  const marksNow = list.keys.session || list.adjust !== null || (cli === "copilot" && list.title === "Select model");
  const marked = useRef(false);
  if (marksNow && models) marked.current = true;
  const marks = marksNow || (models && marked.current);
  const order = view.items.map((_, i) => i).slice(start9, view.whole ? undefined : start9 + PAGE).filter((i) => foldOf(view.items[i]) !== "open");
  // The answer that goes on comes first.
  if (start) order.sort((a, b) => Number(/^Yes\b|^Trust\b/.test(list.items[b].label)) - Number(/^Yes\b|^Trust\b/.test(list.items[a].label)));
  /** The choice that was pressed has the tick at once, not each one the mark passes on its way. */
  const [going, setGoing] = useState<string | null>(null);
  /** The last one that was pressed. Another press can come while the mark is still on its way to the one before. */
  const wanted = useRef<string | null>(null);
  /** It was also to be saved by then. */
  const thenSave = useRef(false);
  const goTo = (label: string, saved: boolean) => {
    wanted.current = label;
    thenSave.current = saved;
    setGoing(label);
  };
  const choose = (i: number) => {
    if (justTurned()) return;
    if (foldOf(view.items[i])) return turnFold(i);
    // Enter would start a login in the browser. What is missing is said, and the login is left to the terminal.
    if (cli === "omp" && isUnset(list, i)) return act(() => markItem(list, i, terminal), false);
    if (!view.whole || !marks) return act(async () => (view.whole ? (await mark(i)) && (await press("enter")()) : marks ? markItem(list, i, terminal) : takeItem(list, i, terminal)), !marks);
    if (going !== null) return goTo(view.items[i].label, false);
    if (busy) return;
    goTo(view.items[i].label, false);
    return follow();
  };
  const follow = async (): Promise<void> => {
    let reached: string | null = null;
    await act(async () => {
      while (wanted.current !== null && reached !== wanted.current) {
        const to: string = wanted.current;
        if (!(await mark(view.items.findIndex((item) => item.label === to)))) return false;
        await settled(read());
        reached = to;
      }
      return true;
    }, false);
    // One more press came at the very end.
    if (reached !== null && wanted.current !== reached) return follow();
    const now = read();
    const saved = thenSave.current && reached !== null && now?.items[now.current]?.label === reached;
    wanted.current = null;
    thenSave.current = false;
    setGoing(null);
    if (saved) await act(press("enter"), true);
  };
  const saves = marks || list.scale !== null || list.keys.save;
  const save = () => act(cli !== "omp" ? press("enter") : list.kind === "scale" ? assign : list.adjust ? commit : press("enter"), true);
  const keyboard = useChoiceKeys({
    card: cardRef,
    items: order.map((id, shown) => ({ id, number: shown < PAGE ? shown + 1 : null })),
    from: menu && turnedFold && view.items.some((i) => foldOf(i) === "open") ? view.items.findIndex((i) => foldOf(i) === "open") + 1 : view.whole ? (menu && usedAt >= 0 ? usedAt : view.current) : kept ? view.current : (placed?.mark ?? list.current),
    same: `${view.kind}\n${view.title}\n${start9}\n${labels(view)}`,
    asks: start,
    // As in the terminal, Enter on a choice also saves it where there is a button for that.
    onEnter: (i) =>
      void (menu
        ? i >= 0
          ? take(i)
          : list.scale
            ? takeStep(list.scale.current)
            : level && takeLevel(level)
        : i < 0
        ? saves && save()
        : foldOf(view.items[i])
          ? turnFold(i)
          : marks && going !== null
          ? goTo(view.items[i].label, true)
          : marks
          ? act(async () => (await (view.whole ? mark(i) : markItem(list, i, terminal))) && (await press("enter")()), true)
          : choose(i)),
    onSide: list.scale
      ? (by) => {
          const next = list.scale!.current + by;
          if (list.scale!.steps[next] !== undefined) void act(() => setScale(list, next, terminal), false);
        }
      : list.adjust && (!menu || ofUsed)
        ? (by) =>
            void act(async () => {
              await stopLooking();
              return press(by > 0 ? "right" : "left")();
            }, false)
        : undefined,
    onPast: (by) => {
      const direction = by > 0 ? "down" : "up";
      if (!early && goesOn(direction)) void act(showMore(direction), false);
    },
    onLeave: onDone,
  });
  const folder = start ? trustedFolder(list) : null;
  const trust = folder !== null;
  const remote = list.title === "Remote Control" && lang === "ko";
  const label = (i: number): string => {
    const text = view.items[i].label;
    if (remote) return REMOTE_KO[text] ?? text;
    if (foldOf(view.items[i])) return text === "▸ More models" ? tr(lang, "모델 더 보기", "More models") : text.slice(2);
    if (!trust || lang !== "ko") return text;
    if (cli === "copilot") return /remember/.test(text) ? "네, 앞으로도 믿습니다" : /^Yes\b/.test(text) ? "네, 이번에만 믿습니다" : "아니요";
    return /^Yes\b|^Trust\b/.test(text) ? "네, 믿는 폴더입니다" : /exit/i.test(text) ? "아니요, 끝내기" : "아니요, 돌아가기";
  };
  // The last step of the models of omp.
  const roleOf = cli === "omp" && view.kind === "scale" ? view.title : null;
  const title = cli === "omp" && view.items.length === 0 && levelOf(view)
    ? tr(lang, "생각 깊이", "Thinking")
    : roleOf !== null
    ? tr(lang, "모델의 역할", "Role of the model")
    : trust
    ? tr(lang, "이 폴더의 파일을 믿고 시작할까요?", "Trust the files in this folder and start?")
    : start
      ? tr(lang, "자동 모드를 기본 권한 모드로 쓸까요?", list.title)
      : lang === "ko"
        ? (/^Select Reasoning Level\b/.test(list.title) ? "생각 깊이" : (TITLES[list.title] ?? list.title))
        : list.title;
  const about = roleOf !== null
    ? tr(lang, `${roleOf} 모델을 어디에 쓸지 고르세요.`, `Choose what ${roleOf} is used for.`)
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
    : remote
    ? list.about.replace(/^This session is available in the Claude mobile app and at\s+(\S+?)\.?$/, "휴대폰의 Claude 앱이나 이 주소에서 이어 갈 수 있습니다.\n$1")
    : list.about;
  // omp goes back to its models after this, where nothing is left to do.
  async function assign() {
    // Enter on a role that this model already has would take it away.
    const now = read()?.scale;
    if (!now?.set) return false;
    await (now.set[now.current] ? writeSession(sessionId, escKey(cli)) : terminal.press("enter"));
    // A model that thinks is asked about that next.
    for (let i = 0; i < 14; i++) {
      await new Promise((r) => setTimeout(r, 50));
      if (levelOf(read())) return true;
    }
    return leave(0);
  }
  const more = (direction: "up" | "down"): ReactNode =>
    goesOn(direction) && (
      <button type="button" disabled={busy || early} onClick={() => void act(list.kind === "read" ? press(direction === "up" ? "pageUp" : "pageDown") : showMore(direction), false)} className="reynr-btn reynr-btn-small w-full text-zinc-400!">
        {direction === "up" ? tr(lang, "위로 더 보기", "Show those above") : tr(lang, "아래로 더 보기", "Show more")}
      </button>
    );

  if (menu) {
    if (closed) return null;
    const isModelsPage = TITLES[view.title] === TITLES["Select model"] && view.items.some((i) => i.used);
    const setNow = picked?.level ?? setBefore ?? level;
    const levels = knownLevels(levelKey) ?? (level ? [setNow ?? level] : []);
    const row = "w-full min-h-8 px-2.5 py-1 rounded-[7px] flex items-center gap-2 text-left text-[13px] text-zinc-200 hover:bg-zinc-800 hover:text-zinc-50";
    const tick = (on: boolean) => <span className="w-3.5 shrink-0 text-blue-300">{on && <LineIcon name="check" className="w-3.5 h-3.5" />}</span>;
    return (
      <section ref={cardRef} aria-label={title} data-list-card data-model-menu {...keyboard.props} className="reynr-popover absolute left-9 bottom-12 z-20 w-[340px] max-w-[calc(100%-2.75rem)] max-h-[60vh] p-1.5 overflow-y-auto! outline-none">
        {(!early || kept) && (roleOf !== null || (view.items.length > 0 && TITLES[view.title] !== TITLES["Select model"])) && <p className="px-2.5 pt-1 pb-1.5 text-xs text-zinc-400">{roleOf !== null ? about : title}</p>}
        {roleOf === null && view.items.length > 0 && view.title === "Switch model?" && about && <p className="px-2.5 pb-1.5 text-xs text-zinc-400 whitespace-pre-line">{about}</p>}
        {early && !kept ? (
          <p role="status" className="px-2.5 py-2 text-[13px] text-zinc-400">{tr(lang, "모델을 불러오는 중", "Loading the models")}</p>
        ) : (
          <>
            {view.kind === "list" && more("up")}
            <div className={view.whole ? "max-h-[36vh] overflow-y-auto!" : undefined}>
            {order.map((i) => {
              const item = view.items[i];
              const known = levelName(lang, item.label.replace(/ \(default\)$/, ""));
              const note = shortNote(item.note);
              const fold = foldOf(item);
              return (
                <button
                  key={`${i} ${item.label}`}
                  type="button"
                  disabled={busy}
                  aria-expanded={fold ? false : undefined}
                  aria-current={item.used || undefined}
                  data-choice={i}
                  title={item.note || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void take(i)}
                  className={`${row} ${keyboard.marked === i ? "bg-zinc-800 text-zinc-50" : ""}`}
                >
                  {fold ? <ChevronIcon className="w-3.5 h-3.5 text-zinc-400" /> : tick(picked?.label !== undefined ? picked.label === item.label : item.used)}
                  <span className="min-w-0 flex-1 break-words">{fold ? label(i) : /^Select Reasoning/.test(view.title) ? known : item.label}</span>
                  {note && <span className="shrink-0 text-xs text-zinc-500">{note}</span>}
                </button>
              );
            })}
            </div>
            {more("down")}
            {view.scale?.steps.map((name, i) => (
              <button key={name} type="button" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void takeStep(i)} className={`${row} ${i === view.scale!.current ? "bg-zinc-800 text-zinc-50" : ""}`}>
                {tick(view.scale!.set?.[i] ?? false)}
                <span className="min-w-0 flex-1 break-words">{name}</span>
              </button>
            ))}
            {((toUsed && !wentToUsed.current && !early) || (kept && last?.list.adjust && !(view.adjust && ofUsed))) && (
              <p role="status" className="mt-1.5 px-2.5 py-2 border-t border-hairline text-xs text-zinc-400">{tr(lang, "고를 수 있는 단계를 확인하는 중", "Looking which levels there are")}</p>
            )}
            {view.adjust && ofUsed && (
              <div className={`px-1.5 pt-2 pb-1 ${view.items.length > 0 ? "mt-1.5 border-t border-hairline" : ""}`}>
                <p className="px-1 pb-1.5 text-xs text-zinc-400">{level ? tr(lang, "생각 깊이", "Thinking") : tr(lang, "고르는 방식", "Routing")}</p>
                {level ? (
                  <div role="group" aria-label={tr(lang, "생각 깊이", "Thinking")} data-levels={knownLevels(levelKey) !== undefined || undefined} className={`p-[3px] rounded-[9px] bg-zinc-950 gap-[3px] ${levels.length > 5 ? "grid grid-cols-4" : "flex"}`}>
                    {knownLevels(levelKey) === undefined ? (
                      <p role="status" className="h-7 px-2 flex items-center text-xs text-zinc-400">{tr(lang, "고를 수 있는 단계를 확인하는 중", "Looking which levels there are")}</p>
                    ) : levels.map((l) => (
                      <button
                        key={l}
                        type="button"
                        disabled={busy}
                        aria-pressed={l === setNow}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void takeLevel(l)}
                        className={`flex-1 min-w-0 h-7 px-1 rounded-[7px] text-xs ${l === setNow ? "bg-zinc-700 text-zinc-50" : "text-zinc-400 hover:text-zinc-100"}`}
                      >
                        {levelName(lang, l)}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1 text-[13px]">
                    <button type="button" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void act(press("left"), false)} aria-label={tr(lang, "이전", "Previous")} className="reynr-btn reynr-btn-small">←</button>
                    <span className="flex-1 text-center text-zinc-200">{view.adjust}</span>
                    <button type="button" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void act(press("right"), false)} aria-label={tr(lang, "다음", "Next")} className="reynr-btn reynr-btn-small">→</button>
                  </div>
                )}
              </div>
            )}
            {/* Codex itself says so for such a model: "Reasoning shortcuts are unavailable for …". */}
            {cli === "codex" && isModels && view.whole && !view.items.some((i) => i.used) && (
              <p data-no-levels className="mt-1.5 border-t border-hairline px-2.5 pt-2 pb-1 text-[12px] text-zinc-500">
                {tr(lang, "지금 쓰는 모델이 이 목록에 없습니다. Codex는 목록에 있는 모델만 생각 깊이를 바꿀 수 있습니다.", "The model in use is not in this list. Codex can change how much it thinks only for the models listed here.")}
              </p>
            )}
            {cli === "codex" && isModelsPage && (
              <button type="button" disabled={busy} data-to-levels onMouseDown={(e) => e.preventDefault()} onClick={() => void take(view.items.findIndex((i) => i.used))} className={`${row} mt-1.5 border-t border-hairline rounded-t-none`}>
                <span className="w-3.5 shrink-0" />
                <span className="flex-1">{tr(lang, "생각 깊이 바꾸기", "Change how much it thinks")}</span>
                <LineIcon name="arrowRight" className="w-3 h-3 text-zinc-500" />
              </button>
            )}
            {view.keys.session && (
              <label className="px-2.5 pt-2 pb-1 flex items-center gap-2 text-xs text-zinc-300">
                <input type="checkbox" checked={onlyHere} onChange={(e) => setOnlyHere(e.target.checked)} className="accent-blue-500" />
                {tr(lang, "이번 작업에만 쓰기", "Only for this task")}
              </label>
            )}
          </>
        )}
        {failed && (
          <p role="alert" className="px-2.5 pt-1.5 pb-1 text-xs text-rose-300">
            {tr(lang, "바꾸지 못했습니다. ", "This could not be changed. ")}
            <button type="button" onClick={onShowTerminal} className="text-zinc-200 hover:underline">
              {tr(lang, "터미널에서 고르기", "Choose it in the terminal")}
            </button>
          </p>
        )}
      </section>
    );
  }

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
              {tr(lang, "닫기 (Esc)", "Close (Esc)")}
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
          <ul className={view.whole ? "max-h-[44vh] shrink-0 overflow-y-auto" : undefined}>
            {order.map((i, shown) => {
              const item = view.items[i];
              const on = marks && (going !== null ? item.label === going : i === view.current);
              // How many there are stands beside the name in omp, too.
              const count = cli === "omp" && view.title === "Models" && /^\d+(?:\/\d+)?$/.test(item.note);
              return (
                <li key={i}>
                  <button
                    type="button"
                    disabled={busy && going === null}
                    aria-pressed={marks ? on : undefined}
                    data-choice={i}
                    // The keyboard stays with the card.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      // That line goes away, and it is not one to choose.
                      if (!foldOf(item)) keyboard.mark(i);
                      void choose(i);
                    }}
                    className={`w-full min-h-9 px-2.5 py-1.5 rounded-[10px] flex items-start gap-2.5 text-left text-[13px] leading-6 text-zinc-200 hover:bg-zinc-700 hover:text-zinc-50 transition ${keyboard.marked === i ? "bg-zinc-700 text-zinc-50" : ""}`}
                  >
                    <span className={`shrink-0 w-6 h-6 rounded-md text-xs tabular-nums flex items-center justify-center ${on ? "bg-blue-500 text-zinc-950" : "bg-zinc-900 text-zinc-400"}`}>
                      {foldOf(item) ? <ChevronIcon /> : on ? <LineIcon name="check" className="w-3.5 h-3.5" /> : shown + 1}
                    </span>
                    <span className="min-w-0 flex-1 break-words">
                      {label(i)}
                      {item.note && !count && <span className="block text-xs leading-5 text-zinc-400">{remote ? (REMOTE_KO[item.note] ?? item.note) : item.note}</span>}
                    </span>
                    {count && <span data-count className="shrink-0 text-xs leading-6 tabular-nums text-zinc-400">{item.note}</span>}
                    {item.used && <span className="shrink-0 text-xs leading-6 text-zinc-400">{tr(lang, "사용 중", "In use")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {entire && !whole && !tried && (
          <p role="status" className="px-2.5 py-1.5 text-xs text-zinc-400">{tr(lang, "나머지 모델을 불러오는 중", "Loading the other models")}</p>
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
        {view.adjust && (
          <div className="mx-1 my-1 p-1 rounded-[10px] bg-zinc-900 flex items-center gap-1 text-[13px]">
            <button type="button" disabled={busy} onClick={() => void act(press("left"), false)} aria-label={tr(lang, "낮추기", "Lower")} className="reynr-btn reynr-btn-small">
              −
            </button>
            <span className="flex-1 text-center text-zinc-200">{view.adjust}</span>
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
        {list.lacks && (
          <p data-list-lacks className="px-2.5 pb-1.5 text-xs leading-5 text-zinc-300">
            {list.lacks === "login"
              ? tr(lang, "아직 로그인하지 않은 회사입니다. 로그인하려면 터미널에서 보기를 누르고 터미널에서 Enter를 누르세요.", "You are not logged in to this provider. To log in, press Open the terminal, then Enter there.")
              : tr(lang, "API 키가 있어야 쓸 수 있습니다. 키는 omp에서 설정합니다.", "This provider needs an API key. It is set up in omp.")}
          </p>
        )}
        {saves && (
          <div className="px-1 pt-1.5 pb-0.5 flex justify-end gap-1.5">
            {list.keys.session && (
              <button type="button" disabled={busy} onClick={() => void act(press("session"), true)} className="reynr-btn reynr-btn-small">
                {tr(lang, "이번 작업만", "Only this task")}
              </button>
            )}
            <button type="button" disabled={busy && going === null} onClick={() => void (going !== null ? goTo(going, true) : save())} className="reynr-btn-primary reynr-btn-small">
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
