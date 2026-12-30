import { useSyncExternalStore } from "react";
import { readQuestion } from "./cliQuestion";
import { tr } from "./i18n";
import type { UiLanguage } from "./settings";
import { commandAtEnter } from "./slashMenu";
import { writeSession, type ReplyTurn } from "./tauri";
import { listIsOpen, screenLines, terminalText, type ReplyCli } from "./terminalText";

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
  /** Not a command: subagents that were stopped after the answer. Null when the CLI does not say how many. */
  helpers?: number | null;
}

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
/** Stands for the result where the chat can't show the conversation that is now open. */
const ELSEWHERE = "Resumed session in ";
/** Where the line of a result begins. omp draws its own frame and what was said with other indents. */
const BEGINS = { copilot: /^ ● (?!MCP Servers reloaded)(\S.*)$/, omp: /^ (?:Warning: |Error: )?([^\s│╭╰├⏱⎋π⠀-⣿].*)$/u };
function newLine(lines: string[], before: string[], cli: "copilot" | "omp"): string | null {
  const count = (all: string[], line: string) => all.filter((l) => l === line).length;
  const isNew = (line: string) => count(lines, line) > count(before, line);
  // Below it are the folder and the box.
  const box = lines.map((l) => (cli === "omp" ? /^ \S.* > ⬢ / : /^[╻▄]/).test(l)).lastIndexOf(true);
  const shown = box < 0 ? lines : lines.slice(0, box);
  const at = shown.findIndex((l) => BEGINS[cli].test(l) && isNew(l));
  if (at < 0) return null;
  const text = [BEGINS[cli].exec(shown[at])![1].trim()];
  for (const line of shown.slice(at + 1)) {
    const more = (cli === "omp" ? /^ ([^\s│╭╰├⏱⎋π].*)$/u : /^ {3}(\S.*)$/).exec(line);
    if (!more || !isNew(line)) break;
    text.push(more[1].trim());
  }
  // More than that is a page of its own.
  return text.length > LONGEST ? null : text.join(" ");
}
/** What Claude Code says with a mark of its own, without the command above it, as /remote-control does. */
function noticeOf(lines: string[], before: string[]): string | null {
  const count = (all: string[], line: string) => all.filter((l) => l === line).length;
  const at = lines.map((l) => /^∷ \S/.test(l) && count(lines, l) > count(before, l)).lastIndexOf(true);
  if (at < 0) return null;
  const text = [lines[at].slice(2).trim()];
  for (const line of lines.slice(at + 1)) {
    if (!/^ {2}\S/.test(line)) break;
    text.push(line.trim());
  }
  return text.join(" ");
}
/**
 * The result of a command on the screen. Claude Code writes it below the command, the others as a
 * line of its own that was not there before. omp says nothing about a model that was chosen.
 */
export function resultOf(lines: string[], before: string[], cli: ReplyCli, command: string): string | null {
  if (cli === "codex") {
    const count = (all: string[], line: string) => all.filter((l) => l === line).length;
    const line = lines.filter((l) => /^• \S/.test(l) && count(lines, l) > count(before, l)).pop();
    return line?.slice(2).trim() ?? null;
  }
  if (cli === "omp" && /^\/(?:resume|switch)\b/.test(command)) {
    // The conversation that was opened is drawn above it.
    const opened = lines.filter((l) => l.trim().startsWith(ELSEWHERE)).pop();
    if (opened) return opened.trim();
  }
  if (cli === "copilot" || cli === "omp") return newLine(lines, before, cli);
  const at = lines.map((l) => l.startsWith("❯") && l.slice(1).trim() === command).lastIndexOf(true);
  const first = /^\s*⎿\s+(\S.*)$/.exec(at < 0 ? "" : (lines[at + 1] ?? ""))?.[1];
  if (!first) return noticeOf(lines, before);
  if (first === "(no content)") return null;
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
/** How long what was typed may take to be drawn. */
const ECHO_MS = 300;
/** How long a result that did not come at once is waited for. */
const LATE_MS = 30_000;
/** The command of each task whose result is still waited for. Another one ends that. */
const late = new Map<string, object>();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Follows a command in the terminal, also while the chat is not shown. `before` is the screen before it. */
export async function watchCommand(
  sessionId: string,
  cli: ReplyCli,
  command: string,
  after: string | null,
  before: string[],
  /** The command made the agent work, as a skill does. What it writes then is its answer. */
  works: () => boolean
) {
  const isOpen = () => listIsOpen(terminalText(sessionId));
  late.delete(sessionId);
  let opened = false;
  // Counted in looks, for the page can stand still while the list is on its way.
  for (let looks = OPENS_MS / 150; !opened && looks > 0; looks--) {
    await wait(150);
    if (cli !== "claude" && works()) return giveRoom(sessionId, false);
    opened = isOpen();
    if (opened || (!works() && looks * 150 <= OPENS_MS - WORKS_MS)) giveRoom(sessionId, true);
  }
  const note: CommandNote = { command, after, open: opened, result: null };
  const elsewhere = opened && (await untilClosed(sessionId, note)) && cli === "codex";
  const result = elsewhere ? ELSEWHERE : cli !== "claude" && works() ? null : resultOf(screenLines(sessionId), before, cli, command);
  giveRoom(sessionId, false);
  if (opened || result) return put(sessionId, note, { ...note, open: false, result });
  // One that asks a server first, such as /remote-control, says later how it went.
  const turn = {};
  late.set(sessionId, turn);
  for (const end = Date.now() + LATE_MS; Date.now() < end; ) {
    await wait(500);
    if (late.get(sessionId) !== turn || works()) return;
    const said = resultOf(screenLines(sessionId), before, cli, command);
    if (said) return put(sessionId, note, { ...note, result: said });
  }
}

/** Shows that the list of `note` is open, until it has been closed. */
async function untilClosed(sessionId: string, note: CommandNote): Promise<boolean> {
  put(sessionId, note, note);
  let elsewhere = false;
  // One list can follow another, such as how much to think after the model.
  for (let closed = 0; closed < 3; closed = listIsOpen(terminalText(sessionId)) ? 0 : closed + 1) {
    elsewhere ||= OTHER_FOLDER.test(terminalText(sessionId));
    await wait(300);
  }
  return elsewhere;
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
  const elsewhere = (await untilClosed(sessionId, note)) && cli === "codex";
  const result = elsewhere ? ELSEWHERE : cli !== "claude" && works() ? null : resultOf(screenLines(sessionId), before, cli, command);
  put(sessionId, note, { ...note, open: false, result });
}

/** Leaves the list without choosing, as the CLI itself says at its end. */
export function closeList(sessionId: string): void {
  if (listIsOpen(terminalText(sessionId))) void writeSession(sessionId, "\x1b").catch(() => {});
}

/** The result in the language of the app where its meaning is certain, else in the words of the CLI. */
export function resultText(lang: UiLanguage, note: Pick<CommandNote, "command" | "result">): string {
  const { result } = note;
  if (!result) return tr(lang, "목록을 닫았습니다", "The list was closed");
  if (result.startsWith(ELSEWHERE)) return tr(lang, "다른 폴더의 대화를 열었습니다. 이 대화는 아직 채팅에 나오지 않으니 터미널에서 이어 가세요.", "Opened a conversation of another folder. The chat can't show it yet, so go on in the terminal.");
  const away = /^This session is from a different directory\.\s*(?:To resume, run:\s*)?(.+)$/.exec(result)?.[1];
  if (away) return tr(lang, `다른 폴더의 대화라 여기서는 열리지 않습니다. 셸에서 이 명령으로 열 수 있습니다: ${away}`, `It is from another folder and does not open here. Open it in a shell with: ${away}`);
  if (lang !== "ko" || note.command !== "/model") return result;
  const changed = /^(?:Set model to|Model changed to) (.+?)( \(default\))?( and saved as your default for new sessions)?\.?$/.exec(result);
  if (changed) return `모델을 바꿨습니다: ${changed[1]}${changed[3] ? " (새 대화에도 적용)" : ""}`;
  const kept = /^Kept model as (.+?)( \(default\))?\.?$/.exec(result);
  return kept ? `모델을 그대로 두었습니다: ${kept[1]}` : result;
}
