import type { IBufferCell, IMarker, Terminal } from "@xterm/xterm";
import { AGENT_CLIS, type CliId } from "./clis";

/** Lines from the end of the terminal, enough to recognise the conversation shown in it. */
const LINES = 400;

const terminals = new Map<string, Terminal>();
/** Lines where something was entered, to move between them. */
const entered = new Map<string, IMarker[]>();
const MAX_MARKS = 500;

export function registerTerminal(sessionId: string, term: Terminal): () => void {
  terminals.set(sessionId, term);
  const stopWatching = watchDrawing(sessionId, term);
  drawnAt.set(sessionId, Date.now());
  const written = term.onWriteParsed?.(() => drawnAt.set(sessionId, Date.now()));
  return () => {
    if (terminals.get(sessionId) !== term) return;
    terminals.delete(sessionId);
    written?.dispose();
    drawnAt.delete(sessionId);
    stopWatching();
    entered.delete(sessionId);
  };
}

const drawnAt = new Map<string, number>();
/** How long ago something was written on the screen of this terminal. 0 when that is not known. */
export const quietFor = (sessionId: string): number => Date.now() - (drawnAt.get(sessionId) ?? Date.now());

/** Calls back each time something was written on the screen of this terminal. */
export function onDrawn(sessionId: string, drawn: () => void): () => void {
  const listener = terminals.get(sessionId)?.onWriteParsed(drawn);
  return () => listener?.dispose();
}

/** Type into a terminal as a paste. Nothing is run until the user presses Enter. */
export function insertText(sessionId: string, text: string): void {
  const term = terminals.get(sessionId);
  term?.paste(text);
  term?.focus();
}

/**
 * Several lines as one paste, for programs that can tell; typed line by line they could be sent too early.
 * To an agent a single line goes as one too: Codex takes many keys at once for a paste that is not over
 * yet, and does not send it at the Enter that follows.
 */
export function asPaste(sessionId: string, text: string, toAgent = false): string {
  if (!(toAgent || text.includes("\n")) || !terminals.get(sessionId)?.modes.bracketedPasteMode) return text;
  // eslint-disable-next-line no-control-regex
  return `\x1b[200~${text.replace(/\x1b/g, "")}\x1b[201~`;
}

export function terminalText(sessionId: string): string {
  readAt.set(sessionId, Date.now());
  const draw = drawing.get(sessionId);
  return draw && Date.now() - draw.since < DRAWING_MS ? draw.before : textNow(sessionId);
}

/**
 * The CLIs say when they begin and end to draw a screen (mode 2026). What arrives in between can come in
 * pieces, so until the end the screen is the one from before. Else a list could be read half drawn.
 */
const drawing = new Map<string, { before: string; since: number }>();
const readAt = new Map<string, number>();
/** A CLI that ended while it drew never says that it is done. */
const DRAWING_MS = 1000;
/** Nobody looks at the screen of most tasks, so theirs is not kept. */
const LOOKED_AT_MS = 3000;

function watchDrawing(sessionId: string, term: Terminal): () => void {
  const on = (params: (number | number[])[], what: () => void) => {
    if (params.includes(2026)) what();
    return false;
  };
  const begin = term.parser?.registerCsiHandler({ prefix: "?", final: "h" }, (p) =>
    on(p, () => {
      if (!drawing.has(sessionId) && Date.now() - (readAt.get(sessionId) ?? 0) < LOOKED_AT_MS) drawing.set(sessionId, { before: textNow(sessionId), since: Date.now() });
    })
  );
  const end = term.parser?.registerCsiHandler({ prefix: "?", final: "l" }, (p) => on(p, () => drawing.delete(sessionId)));
  return () => {
    begin?.dispose();
    end?.dispose();
    drawing.delete(sessionId);
    readAt.delete(sessionId);
  };
}

function textNow(sessionId: string): string {
  const buffer = terminals.get(sessionId)?.buffer.active;
  if (!buffer) return "";
  const lines: string[] = [];
  for (let y = Math.max(0, buffer.length - LINES); y < buffer.length; y++) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
  }
  return lines.join("\n");
}

/** Faint text: dim in Claude Code's dark themes, a grey of its own in the light ones. */
function isFaint(cell: IBufferCell): boolean {
  if (cell.isDim()) return true;
  const color = cell.getFgColor();
  if (cell.isFgPalette()) return color === 8;
  if (!cell.isFgRGB()) return false;
  const parts = [color >> 16, (color >> 8) & 255, color & 255];
  return Math.max(...parts) - Math.min(...parts) <= 8 && parts[0] >= 0x40 && parts[0] <= 0xc0;
}

/**
 * What omp predicts as the next message, or null. It stands in the empty box in a grey of its own with
 * the cursor before it; text of the user is black or white. The colour of the frame says nothing, it
 * goes with how much omp thinks. `whole` is false when the end was cut off at the edge.
 */
export function ompPrediction(sessionId: string): { text: string; whole: boolean } | null {
  const term = terminals.get(sessionId);
  const buffer = term?.buffer.active;
  const box = boxText(screenLines(sessionId), "omp");
  if (!term || !buffer || !box?.text || buffer.cursorX !== 3 || buffer.cursorY !== box.row) return null;
  const line = buffer.getLine(buffer.baseY + box.row);
  let end = 0;
  for (let x = 3; line && x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell?.getChars().trim()) continue;
    const color = cell.getFgColor();
    const parts = [color >> 16, (color >> 8) & 255, color & 255];
    const grey = cell.isFgRGB() && Math.min(...parts) >= 0x50 && Math.max(...parts) <= 0xc0 && Math.max(...parts) - Math.min(...parts) <= 40;
    if (!grey) return null;
    end = x + Math.max(1, cell.getWidth());
  }
  // A wide letter leaves the last column free.
  return end > 0 ? { text: box.text, whole: end < term.cols - 1 } : null;
}

/** The next message a CLI suggests in its empty box. Codex and Copilot suggest none. */
export function suggestionOf(sessionId: string, cli: CliId): string | null {
  if (cli === "claude") return suggestedMessage(sessionId);
  const prediction = cli === "omp" ? ompPrediction(sessionId) : null;
  return prediction?.whole ? prediction.text : null;
}

/**
 * The next message Claude Code suggests in its empty box, or null. It is drawn faint there, with the
 * cursor on its first letter; text the user typed has the usual colour of the terminal.
 */
export function suggestedMessage(sessionId: string): string | null {
  const buffer = terminals.get(sessionId)?.buffer.active;
  if (!buffer) return null;
  for (let y = buffer.length - 1; y >= Math.max(0, buffer.length - LINES); y--) {
    if (!/^❯\s/.test(buffer.getLine(y)?.translateToString(true) ?? "")) continue;
    const parts: string[] = [];
    for (let row = y; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      const text = line?.translateToString(true).slice(2).trim() ?? "";
      if (!line || !text || FRAME.test(text)) break;
      for (let x = 2; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell?.getChars().trim()) continue;
        if (!isFaint(cell) && !(row === y && x === 2 && cell.isInverse())) return null;
      }
      parts.push(text);
    }
    const message = parts.join(" ");
    // One letter could be the cursor on typed text. Before the first message an example is shown here,
    // and during work how to edit what waits.
    return message.length > 1 && !/^(Try "|Press up to )/.test(message) ? message : null;
  }
  return null;
}

/** The start of the line to write in. */
const PROMPT: Record<CliId, RegExp> = { claude: /^❯(?=\s|$)/, codex: /^›(?=\s|$)/, copilot: /^[┃❯](?=\s|$)/, omp: /^╰─(?=\s|$)/, agy: /^>(?=\s|$)/ };

/** Lines on the screen of the terminal, not those scrolled away. */
export function screenLines(sessionId: string): string[] {
  const term = terminals.get(sessionId);
  const buffer = term?.buffer.active;
  if (!term || !buffer) return [];
  return Array.from({ length: term.rows }, (_, y) => (buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? "").trimEnd());
}

/** The box to write in: its first line and what is there, which may be a hint or a suggestion. */
export function boxText(lines: string[], cli: CliId): { row: number; text: string } | null {
  for (let row = lines.length - 1; row >= 0; row--) {
    if (!PROMPT[cli].test(lines[row])) continue;
    // The conversation has lines that start like this too.
    if (cli === "claude" && !/^\s*(?:[─╌]{3}|[─╌]+$)/.test(lines[row - 1] ?? "")) continue;
    // On Windows it draws lines above and below instead of a bar at the side.
    if (cli === "copilot" && !(lines[row].startsWith("❯") ? /^─{10,}/ : /^\s*╻/).test(lines[row - 1] ?? "")) continue;
    // Antigravity marks what was asked and what is chosen in a list with the same sign. Its box has a line on both sides.
    if (cli === "agy") {
      const end = lines.findIndex((l, i) => i > row && FRAME.test(l));
      if (!/^─{20,}$/.test(lines[row - 1] ?? "") || !/^─{20,}$/.test(lines[end] ?? "")) continue;
    }
    return { row, text: lines[row].replace(PROMPT[cli], "").trim() };
  }
  return null;
}

/**
 * Whether nothing is written in the box of the CLI. Only true when that is certain: a hint and a
 * suggestion are faint, and text of the user is not.
 */
export function boxIsEmpty(sessionId: string, cli: CliId): boolean {
  const term = terminals.get(sessionId);
  const buffer = term?.buffer.active;
  if (!term || !buffer) return false;
  const lines = screenLines(sessionId);
  const box = boxText(lines, cli);
  if (!box) return false;
  const start = cli === "omp" ? 3 : 2;
  // omp writes the earlier lines of a long message above, and a hint at the right of an empty box.
  if (cli === "omp" && ompPrediction(sessionId)) return true;
  if (cli === "omp") return !/^\s*[│├]/.test(lines[box.row - 1] ?? "") && /^(?:\s*|\s{12,}\S.*|\s{2,}⇧⇥.*)$/.test(lines[box.row].slice(start));
  for (let row = box.row; row < lines.length; row++) {
    const text = lines[row].slice(row === box.row ? 1 : 0);
    if (row > box.row && (FRAME.test(lines[row]) || !text.trim())) break;
    const line = buffer.getLine(buffer.baseY + row);
    let faint = 0;
    let underCursor = 0;
    for (let x = row === box.row ? 1 : 0; line && x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell?.getChars().trim()) continue;
      if (isFaint(cell)) faint += 1;
      else if (row === box.row && x === start && cell.isInverse()) underCursor += 1;
      else return false;
    }
    // One letter alone under the cursor was typed.
    if (underCursor > 0 && faint === 0) return false;
  }
  return true;
}

const FRAME = /^[─╌━╭╮╰╯├┤│┃╹╻▄▀\s]*$/;
/** Claude Code's note below its box that it goes on when the limit is over. Its Esc closes no list. */
const GOES_ON_LATER = /^\s*Continuing automatically at .* esc to cancel\s*$/i;
const WAY_OUT = /(\besc|⎋)\s+(to\s+)?(save & close|close|dismiss|clear|cancel|back|go back|exit|deny|decline|use session)\b/i;
/** The pages of omp, whose keys are cut off before the one that closes them in a narrow terminal. */
const CUT_OFF = /^│ (?:\[?(?:[⏎⌫⌦↑↓←→␣⇥⎋⌃⌥]|F\d|PgUp)\S* .*…|(?:\S+ · )?\S+ → .*\[ .+ \].*)\s*│$/;
/** A page of Claude Code that is longer than the terminal has its keys further down. */
const GOES_ON = /^\s*▔{10,}(?: [^▔\n]+ )?▔+\s*$[^▔]*\s{3}↓\s*$/m;

/** A page of Copilot that is taller than the terminal: its frame goes on to the last line, and its keys are out of view. */
export function isCutOff(screen: string): boolean {
  const last = screen.trimEnd().split("\n").slice(-8);
  return last.length === 8 && last.every((l) => /^│ .{40,} │$/.test(l) && l.length === last[0].length);
}

/** A list Codex shows in the middle, above its box, which can still be seen: its lines, moved to the left. */
export function popupText(screen: string): string | null {
  const lines = screen.trimEnd().split("\n");
  const end = lines.reduce((at, l, i) => (/^\s{4,}enter \w+ · esc \w+\s*$/.test(l) ? i : at), -1);
  const box = lines.findIndex((l, i) => i > end && l.trim());
  if (end < 0 || !/^›(?=\s|$)/.test(lines[box] ?? "")) return null;
  let start = end;
  while (start > 0 && /^(?:\s{4,}\S.*|\s*)$/.test(lines[start - 1])) start--;
  const own = lines.slice(start, end + 1);
  const indent = Math.min(...own.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return own.map((l) => l.slice(indent)).join("\n");
}

/**
 * Whether the CLI shows a list or a settings page, such as after /model or /resume. It tells nobody,
 * but text and Enter would choose something there. All of them say at the very end how to leave.
 */
export function listIsOpen(screen: string): boolean {
  // While Antigravity works it says "esc to cancel" too, right below its box.
  const [edge, end] = screen.split("\n").filter((l) => l.trim()).slice(-2);
  if (/^esc to cancel(\s{2,}|$)/.test(end ?? "") && /^─{20,}$/.test(edge)) return false;
  // And below its slash commands, which are no page: they go away with the text in the box.
  if (/^\s*↑\/↓ navigate · enter select · tab\b/.test(edge ?? "")) return false;
  // Its /hooks names no key that closes it, which Esc does.
  if (/^\s*↑\/↓ navigate · enter select\s*$/.test(edge ?? "") || /^\s*↑\/↓ navigate · enter select\s*$/.test(end ?? "")) return true;
  const last = screen.split("\n").filter((l) => !FRAME.test(l) && !GOES_ON_LATER.test(l)).slice(-2);
  return popupText(screen) !== null || isCutOff(screen) || WAY_OUT.test(last.join(" ")) || GOES_ON.test(screen.trimEnd().split("\n").slice(-200).join("\n")) || CUT_OFF.test(last[last.length - 1]?.trim() ?? "");
}

/**
 * What to recognise the conversation by. A list such as that of /resume names other conversations, so
 * nothing of it says which one this is.
 */
export function conversationText(sessionId: string): string {
  const screen = terminalText(sessionId);
  return listIsOpen(screen) ? "" : screen;
}

/** What an arrow key sends in the mode the program chose. */
export function arrowKey(sessionId: string, key: "up" | "down" | "left" | "right"): string {
  const application = terminals.get(sessionId)?.modes.applicationCursorKeysMode;
  return `\x1b${application ? "O" : "["}${{ up: "A", down: "B", right: "C", left: "D" }[key]}`;
}

/** Whether a program has the whole screen, so nothing it showed before can be scrolled back to. */
export function isFullScreen(sessionId: string): boolean {
  return terminals.get(sessionId)?.buffer.active.type === "alternate";
}

/** Remember the cursor's line when the user presses Enter on it. */
export function markEntered(sessionId: string): void {
  const term = terminals.get(sessionId);
  const buffer = term?.buffer.active;
  if (!term || buffer?.type !== "normal") return;
  const line = buffer.baseY + buffer.cursorY;
  if (!buffer.getLine(line)?.translateToString(true).trim()) return;
  const marks = (entered.get(sessionId) ?? []).filter((m) => !m.isDisposed && m.line !== line);
  const mark = term.registerMarker(0);
  if (mark) entered.set(sessionId, [...marks, mark].slice(-MAX_MARKS));
}

/** Line to scroll to from the one at the top of the screen, or null when there is none. */
export function jumpTarget(lines: number[], top: number, direction: -1 | 1): number | null {
  const found = lines.filter((l) => (direction < 0 ? l < top : l > top));
  if (found.length === 0) return null;
  return direction < 0 ? Math.max(...found) : Math.min(...found);
}

/** Scroll to the previous or next entered line. Full-screen programs keep no lines to go back to. */
export function jumpToEntered(sessionId: string, direction: -1 | 1): void {
  const term = terminals.get(sessionId);
  if (!term || term.buffer.active.type !== "normal") return;
  const lines = (entered.get(sessionId) ?? []).filter((m) => !m.isDisposed).map((m) => m.line);
  const target = jumpTarget(lines, term.buffer.active.viewportY, direction);
  if (target !== null) term.scrollToLine(target);
  else if (direction > 0) term.scrollToBottom();
}

export type ReplyCli = CliId;

/** The CLI whose saved conversation can be shown, or null for a shell or another program. */
export function replyCli(command: string | undefined): ReplyCli | null {
  const program = command?.trim().split(/\s+/)[0].split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, "");
  return AGENT_CLIS.find((c) => c.id === program)?.id ?? null;
}
