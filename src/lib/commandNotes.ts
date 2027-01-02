import { levelName } from "./cliState";
import { useSyncExternalStore } from "react";
import { readQuestion } from "./cliQuestion";
import { tr } from "./i18n";
import type { UiLanguage } from "./settings";
import { commandAtEnter } from "./slashMenu";
import { isMacOS, writeSession, type ReplyTurn } from "./tauri";
import { listIsOpen, screenLines, terminalText, type ReplyCli } from "./terminalText";
import { followElsewhere } from "./useConversation";

/** What became of a command that gets no answer, such as /model. Kept until the app is closed. */
export interface CommandNote {
  command: string;
  /** The last turn when it was sent (`ReplyTurn.at`). */
  after: string | null;
  /** When it was written in the terminal, where the last turn is not known. `placed` finds `after`. */
  typedAt?: number;
  /** Its list waits in the terminal for the user to choose. */
  open: boolean;
  /** What the CLI wrote about it, in its own words. Null when it wrote nothing that can be read. */
  result: string | null;
  /** It ended without a list and without a result that can be shown: whether the CLI wrote anything at all. */
  silent?: "nothing" | "more";
  /** Not a command: subagents that were stopped after the answer. Null when the CLI does not say how many. */
  helpers?: number | null;
  /** From the model button, which shows itself what became of it. */
  quiet?: boolean;
}

const MODEL_IS = /^(?:Set model to|Model set to|Kept model as|Model changed (?:to|from)|Default model:) /;
/** Nothing that the button does not say already. */
export const isSaid = (note: CommandNote): boolean => note.quiet === true && !note.silent && (note.result === null || MODEL_IS.test(note.result));

const NONE: CommandNote[] = [];
const notes = new Map<string, CommandNote[]>();
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};
const put = (sessionId: string, note: CommandNote, next: CommandNote | null) => {
  const others = (notes.get(sessionId) ?? NONE).filter((n) => n !== note);
  notes.set(sessionId, next ? [...others, next] : others);
  listeners.forEach((notify) => notify());
};
export const useCommandNotes = (sessionId: string): CommandNote[] =>
  useSyncExternalStore(subscribe, () => notes.get(sessionId) ?? NONE);

/** The notes with the turn they belong below, also those of commands written in the terminal. */
export function placed(all: CommandNote[], turns: Pick<ReplyTurn, "at">[]): CommandNote[] {
  if (all.every((n) => n.typedAt === undefined)) return all;
  return all.map((n) => {
    const { typedAt } = n;
    if (typedAt === undefined) return n;
    return { ...n, after: turns.filter((t) => t.at && Date.parse(t.at) <= typedAt).pop()?.at ?? null };
  });
}

/** Leaves a line that subagents were stopped, for the answer above it may still promise their results. */
export function noteStoppedHelpers(sessionId: string, helpers: number | null): void {
  const note: CommandNote = { command: "", after: null, typedAt: Date.now(), open: false, result: null, helpers };
  put(sessionId, note, note);
}
export function stoppedText(lang: UiLanguage, helpers: number | null): string {
  if (helpers === null) return tr(lang, "보조 에이전트를 중단했습니다", "You stopped the subagents");
  return tr(lang, `보조 에이전트 ${helpers}개를 중단했습니다`, `You stopped ${helpers} subagent${helpers === 1 ? "" : "s"}`);
}

const LONGEST = 3;
/** Codex asks this when the conversation that was chosen began in another folder. */
const OTHER_FOLDER = /^\s*Working directory · resume\s*$/m;
/** The folder it names there, or "" when that can't be read. A long one goes on in the next line. */
export function otherFolder(screen: string): string | null {
  if (!OTHER_FOLDER.test(screen)) return null;
  return /1\. Use session directory \(([^)]*)\)/.exec(screen.slice(screen.search(OTHER_FOLDER)))?.[1].replace(/\s*\n\s*/g, "") ?? "";
}
/** Stands for the result where the chat can't show the conversation that is now open. */
const ELSEWHERE = "Resumed session in ";
/** And where it does. */
const SHOWN_HERE = "Shown here: ";
/**
 * What is said of a conversation that was chosen in /resume. One of another folder is looked for, and
 * then the chat shows it. Null when nothing more is to be said than of any other command.
 */
async function afterResume(sessionId: string, cli: ReplyCli, command: string, folder: string | null, result: string | null) {
  // Copilot says nothing about it, and marks it on the screen like one of this folder.
  if (cli === "copilot" && /^\/resume\b/.test(command)) void followElsewhere(sessionId, "");
  if (folder === null && !(cli === "omp" && result?.startsWith(ELSEWHERE))) return null;
  const from = folder ?? result!.slice(ELSEWHERE.length);
  const shown = await followElsewhere(sessionId, from);
  return shown ? { after: shown.last, typedAt: undefined, result: SHOWN_HERE + from } : { result: ELSEWHERE + from };
}
/** Stands for the result of Copilot where the model changes once the work is done. */
const LATER = "After this work: ";
/** Where the line of a result begins. omp draws its own frame and what was said with other indents. */
const BEGINS = { copilot: /^ ● (?!MCP Servers reloaded)(\S.*)$/, omp: /^ (?!Update Available$|New version \S+ is available)(?:Warning: |Error: )?([^\s│╭╰├⏱⎋π⠀-⣿].*)$/u };
function newLine(lines: string[], before: string[], cli: "copilot" | "omp", isResult: (text: string) => boolean): string | null {
  const count = (all: string[], line: string) => all.filter((l) => l === line).length;
  const isNew = (line: string) => count(lines, line) > count(before, line);
  // Below it are the folder and the box.
  const box = lines.map((l) => (cli === "omp" ? /^ \S.* > ⬢ / : /^[╻▄]/).test(l)).lastIndexOf(true);
  const shown = box < 0 ? lines : lines.slice(0, box);
  const at = shown.findIndex((l) => BEGINS[cli].test(l) && isNew(l) && isResult(BEGINS[cli].exec(l)![1]));
  if (at < 0) return null;
  const text = [BEGINS[cli].exec(shown[at])![1].trim()];
  for (const line of shown.slice(at + 1)) {
    const more = (cli === "omp" ? /^ ([^\s│╭╰├⏱⎋π].*)$/u : /^ {3}(\S.*)$/).exec(line);
    if (!more || !isNew(line)) break;
    text.push(more[1].trim());
  }
  // More than that is a page of its own, and so is what stands below a heading.
  return text.length > LONGEST || text[text.length - 1].endsWith(":") ? null : text.join(" ");
}
/** Whether a line of the terminal is one of the answer, or a part of one that was too long for it. */
function isOfAnswer(text: string, answer: string): boolean {
  const plain = (s: string) => s.replace(/[*_`#>|\s]/g, "");
  const line = plain(text);
  return line !== "" && answer.split("\n").some((l) => plain(l) === line || (line.length >= 12 && plain(l).includes(line)));
}
/** With its address, which a narrow terminal breaks. */
const REMOTE_ON = /^\/remote-control is active\b.*?(https:\/\/\S.*)$/;
export const remoteAddress = (result: string | null): string | null => REMOTE_ON.exec(result ?? "")?.[1].replace(/\s+/g, "") ?? null;
/** What Claude Code says with a mark of its own, without the command above it, as /remote-control does. Once that is on it has no mark either. */
function noticeOf(lines: string[], before: string[]): string | null {
  const count = (all: string[], line: string) => all.filter((l) => l === line).length;
  const at = lines.map((l) => /^(?:∷ \S| {2}\/remote-control is active\b)/.test(l) && count(lines, l) > count(before, l)).lastIndexOf(true);
  if (at < 0) return null;
  const text = [lines[at].slice(2).trim()];
  for (const line of lines.slice(at + 1)) {
    if (!/^ {2}\S/.test(line)) break;
    text.push(line.trim());
  }
  return text.join(" ");
}
/**
 * The result of a command on the screen. Claude Code and Antigravity write it below the command, the others as a
 * line of its own that was not there before. omp says nothing about a model that was chosen.
 * `busy`: the agent works meanwhile, and what it writes is new too. `answer` is its last one: closing a
 * page can bring lines of it back that were not on the screen before.
 */
export function resultOf(lines: string[], before: string[], cli: ReplyCli, command: string, busy = false, answer = ""): string | null {
  const isResult = (text: string) => !isOfAnswer(text, answer) && (!busy || !/^\/model\b/.test(command) || MODEL_IS.test(text));
  if (cli === "copilot") {
    // Its scroll bar comes with longer output, and would make every line a new one.
    const plain = (all: string[]) => all.map((l) => l.replace(/\s*┃\s*$/, ""));
    // While it works it keeps the choice for later, in the lines above its box.
    const kept = busy && /^\/model\b/.test(command) ? lines.map((l) => /^\s*[└├]\s*\/model\s+(\S.*?)\s*┃?\s*$/.exec(l)?.[1]).filter(Boolean).pop() : null;
    if (kept) return LATER + kept;
    return newLine(plain(lines), plain(before), cli, isResult);
  }
  if (cli === "codex") {
    const count = (all: string[], line: string) => all.filter((l) => l === line).length;
    const line = lines.filter((l) => /^• (?!Working \()\S/.test(l) && count(lines, l) > count(before, l) && isResult(l.slice(2))).pop();
    return line?.slice(2).trim() ?? null;
  }
  if (cli === "omp" && /^\/(?:resume|switch)\b/.test(command)) {
    // The conversation that was opened is drawn above it.
    const opened = lines.filter((l) => l.trim().startsWith(ELSEWHERE)).pop();
    if (opened) return opened.trim();
  }
  if (cli === "omp") return newLine(lines, before, cli, isResult);
  const at = lines.map((l) => l.startsWith(cli === "agy" ? ">" : "❯") && l.slice(1).trim() === command).lastIndexOf(true);
  const first = /^\s*⎿\s+(\S.*)$/.exec(at < 0 ? "" : (lines[at + 1] ?? ""))?.[1];
  if (!first) return noticeOf(lines, before);
  // Closed without a choice.
  if (first === "(no content)" || (cli === "agy" && /^Exited \/\S+ command$/.test(first))) return null;
  const rest: string[] = [];
  // It says with which command to open it, which is all that helps. The lines may stand apart.
  if (first.startsWith("This session is from a different directory")) {
    for (const line of lines.slice(at + 2)) {
      if (/^\S|^\s*\(/.test(line)) break;
      if (line.trim()) rest.push(line.trim());
    }
    return [first, ...rest].join(" ");
  }
  for (const line of lines.slice(at + 2)) {
    if (!/^\s{4,}\S/.test(line)) break;
    rest.push(line.trim());
  }
  // More than a wrapped line is a page of its own, such as that of /context.
  return rest.length >= LONGEST ? null : [first, ...rest].join(" ");
}

/** These begin another conversation or end the agent, which the chat shows by itself. */
const SHOWS_ITSELF = /^\/(?:clear|new|reset|exit|quit)\b/;
/** Whether the CLI wrote anything besides the command. Lines that only count or move are the same ones. */
export function wroteMore(lines: string[], before: string[], command: string): boolean {
  const plain = (all: string[]) => new Set(all.map((l) => l.replace(/[^\p{L}]+/gu, " ").trim()).filter(Boolean));
  const was = plain(before);
  const own = [...plain([command])][0];
  return [...plain(lines)].some((l) => !was.has(l) && l !== own);
}

/** Tasks whose command may have a list or a page open that is shown in the chat. */
const roomy = new Set<string>();
/**
 * Whether the terminal behind the chat needs its usual size at least. In a smaller one the CLIs cut off
 * keys, so that a list is not known to be open, and names, so that one can't be told from another.
 */
export const useNeedsRoom = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => roomy.has(sessionId));
function giveRoom(sessionId: string, on: boolean) {
  if (on === roomy.has(sessionId)) return;
  if (on) roomy.add(sessionId);
  else roomy.delete(sessionId);
  listeners.forEach((notify) => notify());
}

/** Tasks whose agent asks something in a form, of which the terminal shows only what fits. */
const tall = new Set<string>();
export const useNeedsHeight = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => tall.has(sessionId));
export function giveHeight(sessionId: string, on: boolean) {
  if (on === tall.has(sessionId)) return;
  if (on) tall.add(sessionId);
  else tall.delete(sessionId);
  listeners.forEach((notify) => notify());
}

/** A command that makes the agent work has said so by then. */
const WORKS_MS = 600;
const OPENS_MS = 3000;
const LOOK_MS = 30;
/** How long what was typed may take to be drawn. */
const ECHO_MS = 300;
/** How long a result that did not come at once is waited for. */
const LATE_MS = 30_000;
/** The command of each task whose result is still waited for. Another one ends that. */
const late = new Map<string, object>();
/** The last command of each task. */
const latest = new Map<string, object>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Follows a command in the terminal, also while the chat is not shown. `before` is the screen before it. */
export async function watchCommand(
  sessionId: string,
  cli: ReplyCli,
  command: string,
  after: string | null,
  before: string[],
  /** The command made the agent work, as a skill does. What it writes then is its answer. */
  works: () => boolean,
  quiet = false,
  busy = false,
  answer = "",
  /** When it was sent from elsewhere than the chat, which knows the last turn. */
  typedAt?: number
) {
  const isOpen = () => listIsOpen(terminalText(sessionId));
  late.delete(sessionId);
  // A list that was just closed counts as open for a moment more. The one that opens now is another.
  const turn = {};
  latest.set(sessionId, turn);
  let opened = false;
  let worked = false;
  // Counted in looks, for the page can stand still while the list is on its way.
  for (let looks = OPENS_MS / LOOK_MS; !opened && looks > 0; looks--) {
    await wait(LOOK_MS);
    worked ||= works();
    if (cli !== "claude" && worked) return giveRoom(sessionId, false);
    opened = isOpen();
    if (opened || (!works() && looks * LOOK_MS <= OPENS_MS - WORKS_MS)) giveRoom(sessionId, true);
  }
  const note: CommandNote = { command, after, open: opened, result: null, ...(quiet && { quiet }), ...(typedAt !== undefined && { typedAt }) };
  const folder = opened ? await untilClosed(sessionId, note, () => latest.get(sessionId) !== turn) : null;
  const result = cli !== "claude" && works() ? null : resultOf(screenLines(sessionId), before, cli, command, busy, answer);
  const resumed = opened && (await afterResume(sessionId, cli, command, folder, result));
  giveRoom(sessionId, false);
  if (resumed) return put(sessionId, note, { ...note, open: false, ...resumed });
  if (opened || result) return put(sessionId, note, { ...note, open: false, result });
  let shown = note;
  if (!worked && !SHOWS_ITSELF.test(command)) {
    shown = { ...note, silent: wroteMore(screenLines(sessionId), before, command) ? "more" : "nothing" };
    put(sessionId, note, shown);
  }
  // One that asks a server first, such as /remote-control, says later how it went.
  late.set(sessionId, turn);
  for (const end = Date.now() + LATE_MS; Date.now() < end; ) {
    await wait(500);
    if (late.get(sessionId) !== turn) return;
    // It was a skill after all, which has its own place in the chat.
    if (works()) return put(sessionId, shown, null);
    const said = resultOf(screenLines(sessionId), before, cli, command, busy, answer);
    if (said) return put(sessionId, shown, { ...note, result: said });
  }
}

/** Shows that the list of `note` is open, until it has been closed. */
async function untilClosed(sessionId: string, note: CommandNote, followed = () => false): Promise<string | null> {
  put(sessionId, note, note);
  let folder: string | null = null;
  // One list can follow another, such as how much to think after the model.
  for (let closed = 0; closed < 3; closed = listIsOpen(terminalText(sessionId)) ? 0 : closed + 1) {
    folder = otherFolder(terminalText(sessionId)) || folder;
    for (let i = 0; i < 10; i++) {
      if (followed()) return folder;
      await wait(LOOK_MS);
    }
  }
  return folder;
}

const typing = new Map<string, object>();

/**
 * Enter was pressed in the terminal of an agent. A command that opens a list or a page there is noted
 * as one from the chat is. Anything else that is written in the terminal is not.
 */
export async function watchTyped(sessionId: string, cli: ReplyCli, works: () => boolean) {
  const turn = {};
  typing.set(sessionId, turn);
  const typedAt = Date.now();
  const before = screenLines(sessionId);
  let command = commandAtEnter(before, cli);
  let opened = false;
  // The last letters may not be on the screen yet.
  for (const end = typedAt + OPENS_MS; !opened && Date.now() < end; ) {
    await wait(30);
    if (typing.get(sessionId) !== turn) return;
    const screen = terminalText(sessionId);
    opened = listIsOpen(screen) && readQuestion(screen, cli) === null;
    if (!opened && Date.now() < typedAt + ECHO_MS) command = commandAtEnter(screenLines(sessionId), cli) ?? command;
  }
  // An open one is followed already, such as one from the chat.
  if (!opened || !command || (notes.get(sessionId) ?? NONE).some((n) => n.open)) return;
  const note: CommandNote = { command, after: null, typedAt, open: true, result: null };
  const folder = await untilClosed(sessionId, note);
  const result = cli !== "claude" && works() ? null : resultOf(screenLines(sessionId), before, cli, command);
  put(sessionId, note, { ...note, open: false, result, ...(await afterResume(sessionId, cli, command, folder, result)) });
}

/**
 * omp waits a second after a lone Esc, for more could follow. A second one that is pressed meanwhile, since
 * the list is still there, stops the agent. In this form it is taken at once. On Windows the daemon does that.
 */
export const escKey = (cli: ReplyCli): string => (cli === "omp" && isMacOS() ? "\x1b[27u" : "\x1b");

/** Leaves the list without choosing, as the CLI itself says at its end. */
export function closeList(sessionId: string, cli: ReplyCli): void {
  if (listIsOpen(terminalText(sessionId))) void writeSession(sessionId, escKey(cli)).catch(() => {});
}

const SLOW_MS = 1500;
/**
 * Leaves it for good. One Esc is not always enough: in /config of Claude Code the first one only goes
 * back to the tabs, and omp has pages within pages. Another is pressed only while a page is still open
 * well after the last one, since an Esc too many would stop an agent that works. A question of the
 * agent is never answered by this. True once nothing is open.
 */
export async function leaveList(sessionId: string, cli: ReplyCli, first = 0): Promise<boolean> {
  const isOpen = () => listIsOpen(terminalText(sessionId)) && readQuestion(terminalText(sessionId), cli) === null;
  for (let i = 0; i < 5; i++) {
    const shown = terminalText(sessionId);
    for (let left = i === 0 ? first : cli === "omp" ? 400 : 900; left > 0 && isOpen(); left -= 30) await wait(30);
    // Nothing at all came of the last one yet: a computer that is busy.
    for (let left = i === 0 ? 0 : SLOW_MS; left > 0 && isOpen() && terminalText(sessionId) === shown; left -= 30) await wait(30);
    if (!isOpen()) return true;
    closeList(sessionId, cli);
  }
  return !isOpen();
}

const AWAY = /^This session is from a different directory\.\s*(?:To resume, run:\s*)?(.+)$/;
/** The conversation that Claude Code did not open because it is from another folder. */
export const awayConversation = (result: string | null): string | null => /--resume\s+(\S+)$/.exec(AWAY.exec(result ?? "")?.[1] ?? "")?.[1].match(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)?.[0] ?? null;

/** The result in the language of the app where its meaning is certain, else in the words of the CLI. */
export function resultText(lang: UiLanguage, note: Pick<CommandNote, "command" | "result">): string {
  const { result } = note;
  if (!result) return tr(lang, "목록을 닫았습니다", "The list was closed");
  if (result.startsWith(SHOWN_HERE)) return tr(lang, "다른 폴더의 대화를 열었습니다. 여기서 이어 가면 됩니다. 변경과 기록 탭은 계속 이 작업의 폴더를 보여 줍니다.", "Opened a conversation of another folder. You can go on here. The Changes and History tabs still show the folder of this task.");
  if (result.startsWith(ELSEWHERE)) return tr(lang, "다른 폴더의 대화를 열었습니다. 어느 대화인지 확실하지 않아 채팅에 보여 주지 못하니 터미널에서 이어 가세요.", "Opened a conversation of another folder. It is not certain which one it is, so the chat can't show it. Go on in the terminal.");
  if (result.startsWith(LATER)) return tr(lang, `지금 하는 일이 끝나면 모델이 바뀝니다: ${result.slice(LATER.length)}`, `The model changes once this work is done: ${result.slice(LATER.length)}`);
  if (remoteAddress(result)) return tr(lang, "원격 연결을 켰습니다. 휴대폰의 Claude 앱이나 이 주소에서 이 대화를 이어 갈 수 있습니다.", "Remote control is on. Continue this conversation in the Claude app on your phone or at this address.");
  if (result === "Remote Control disconnected.") return tr(lang, "원격 연결을 끊었습니다.", result);
  const away = AWAY.exec(result)?.[1];
  if (away && awayConversation(result)) return tr(lang, "다른 폴더의 대화라 이 작업에서는 열리지 않습니다. 이 폴더의 새 작업으로 가져올 수 있습니다. 원래 대화는 그대로 둡니다.", "It is from another folder and does not open in this task. You can bring it into a new task of this folder. The first one stays as it is.");
  if (away) return tr(lang, `다른 폴더의 대화라 여기서는 열리지 않습니다. 셸에서 이 명령으로 열 수 있습니다: ${away}`, `It is from another folder and does not open here. Open it in a shell with: ${away}`);
  if (lang !== "ko" || note.command !== "/model") return result;
  const changed = /^(?:Set model to|Model set to|Model changed to) (.+?)( \(default\))?( and saved as your default for new sessions)?(?: with (\S+) effort)?(?: ● .*)?\.?$/.exec(result);
  if (changed) return `모델을 바꿨습니다: ${changed[1]}${changed[4] ? ` · ${levelName(lang, changed[4])}` : ""}${changed[3] ? " (새 대화에도 적용)" : ""}`;
  const kept = /^Kept model as (.+?)( \(default\))?\.?$/.exec(result);
  return kept ? `모델을 그대로 두었습니다: ${kept[1]}` : result;
}
