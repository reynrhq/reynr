import type { ReplyCli } from "./terminalText";

/** What the keys of omp's card deck do: yes, no, skip, write a note, back to the card before, send. */
export type DeckKey = "right" | "left" | "skip" | "up" | "down" | "enter";

/** A yes-or-no question a CLI asks before it runs or changes something, in its own words. */
export interface CliQuestion {
  ask: string;
  /** What it wants to do, with every remark the CLI makes about it. */
  subject: string;
  options: string[];
  /** The option Enter would choose now. */
  current: number;
  /** Something is written in omp's box: arrows first go through that text. It has a key of its own to approve. */
  written?: boolean;
  /** Set when the agent offers choices instead of asking for permission. */
  choice?: {
    /** What the agent wrote below each option. */
    notes: string[];
    /** Several may be chosen: whether each is. Null for the line that submits them, if there is one. */
    checked: (boolean | null)[] | null;
    /** The option that takes the user's own words, or -1. It is empty until something is written there. */
    other: number;
    /** The user's own words end the question, together with all that is chosen. */
    wordsEnd: boolean;
    /** The answers so far are shown once more before they are sent. */
    review: boolean;
    /** A field to fill in instead of options: what it holds now, and what it suggests while empty. */
    field?: { value: string; hint: string; /** One of a list, which the left and right arrows go through. */ list: string | null };
    /** A card of a deck, answered with one key for each option. */
    keys?: DeckKey[];
    /** The field is a note on the card, which answers nothing. */
    note?: boolean;
    /** Nothing has to be chosen. */
    optional?: boolean;
    /** Enter answers with all that are chosen, from any of them. */
    enterSends?: boolean;
    /** The user's own words are written in a field that Enter opens: whether it is open. */
    writing?: boolean;
  };
}


/** How each CLI begins the questions that are read here. Any other question is left to the terminal. */
const ASKS: Record<Exclude<ReplyCli, "agy">, RegExp> = {
  claude: /^Do you want to .+\?$/,
  codex: /^Would you like to .+\?$/,
  copilot: /^Do you want to .+\?$/,
  omp: /^╭─ (Allow tool: \S+) ─+╮$/,
};
const FOOTERS: Record<Exclude<ReplyCli, "agy">, RegExp> = {
  claude: /\besc to cancel\b/i,
  codex: /^Press enter to confirm or esc to cancel$/i,
  copilot: /\benter to select · esc to cancel\b/i,
  // With something in its box, omp offers to send that along with a refusal.
  omp: /⏎ (select|deny and send) .*⎋ deny/,
};
const RULE = /^[─╌━╭╮╰╯├┤│┃\s]+$/;
const MARKED = /^[❯›]\s+/;

/** Without the frames that are drawn around it. */
function bare(line: string): string {
  let text = line.trimEnd();
  for (let i = 0; i < 2; i++) text = text.replace(/^\s?[│┃] ?/, "").replace(/\s*[│┃]$/, "");
  return text;
}

const lastIndex = (lines: string[], from: number, test: (line: string) => boolean) => {
  for (let i = from; i >= 0; i--) if (test(lines[i])) return i;
  return -1;
};

/** The choices Claude Code offers with its question tool, or null when any part of them is not certain. */
function claudeChoice(lines: string[]): CliQuestion | null {
  // The keys at the bottom take two lines or more in a narrow terminal.
  let footer = lines.length;
  for (let n = 1; n <= 3 && footer === lines.length; n++) {
    const keys = lines.slice(-n).map((l) => l.trim()).join(" ");
    if (/^↑\/↓ to navigate · .*esc to cancel$/.test(keys)) footer = lines.length - n;
  }
  if (footer === lines.length) return null;
  const top = lastIndex(lines, footer - 1, (l) => /^─{20,}$/.test(l.trim()));
  if (top < 0 || !/^\s*Ask( · |\s{2,})\S/.test(lines[top + 1] ?? "")) return null;
  const OPTION = /^ {2}(?:([❯›]) | {2})(\d+)\. (?:\[(.)\] )?(.+)$/;
  const start = lastIndex(lines, footer - 1, (l) => OPTION.exec(l)?.[2] === "1");
  if (start < top + 2) return null;

  const options: string[] = [];
  const notes: string[] = [];
  const checked: (boolean | null)[] = [];
  let current = -1;
  let submit = false;
  for (const line of lines.slice(start, footer)) {
    if (!line) continue;
    const found = OPTION.exec(line);
    const last = /^ {2}(?:([❯›]) | {2}) {3}(Submit|Next)$/.exec(line);
    if (submit || /^\s*[↑↓┌└│╭╰]/.test(line)) return null;
    if (last && checked.some((c) => c !== null)) {
      submit = true;
      if (last[1]) current = options.length;
      // "Next" while more questions follow.
      options.push(last[2]);
      notes.push("");
      checked.push(null);
    } else if (found) {
      if (Number(found[2]) !== options.length + 1) return null;
      if (found[1]) current = options.length;
      options.push(found[4]);
      notes.push("");
      checked.push(found[3] === undefined ? null : found[3] !== " ");
    } else notes[notes.length - 1] = `${notes[notes.length - 1]} ${line.trim()}`.trim();
  }
  const several = checked.some((c) => c !== null);
  if (options.length < 2 || current < 0 || several !== submit) return null;
  const head = lines.slice(top + 2, start).map((l) => bare(l.trim()).trim()).filter(Boolean);
  if (head.length === 0) return null;
  const review = options[0] === "Submit answers";
  const other = review ? -1 : options.length - (submit ? 2 : 1);
  if (options[other] === "Type something else") options[other] = "";
  return {
    ask: review ? "" : head.join(" "),
    subject: review ? head.map((l) => l.replace(/:\s+/, ": ")).join("\n") : "",
    options,
    current,
    choice: { notes, checked: several ? checked : null, other, wordsEnd: !several, review },
  };
}

/** A field of Copilot's form that takes words or a number, in a box of its own. */
function copilotField(all: string[]): CliQuestion | null {
  const lines = all.map((l) => l.trimEnd());
  const isRule = (l: string) => /^─{20,}$/.test(l.trim());
  const footer = lastIndex(lines, lines.length - 1, (l) => /^ (?:↑\/↓ adjust · )?enter accept · /.test(l));
  const end = footer < 0 ? -1 : lines.findIndex((l, i) => i > footer && isRule(l));
  const top = lastIndex(lines, footer - 1, isRule);
  if (end < 0 || top < 0 || lines[top + 1]?.trim() !== "Copilot needs information." || lines.slice(end + 1).some((l) => l && !/^[╻╹┃]/.test(l))) return null;
  if (!/ · esc (?:cancel|clear)$/.test(lines.slice(footer, end).map((l) => l.trim()).filter(Boolean).join(" "))) return null;
  const from = lines.findIndex((l, i) => i > top && /^ ▄{20,}$/.test(l));
  const to = lines.findIndex((l, i) => i > from && /^ ▀{20,}$/.test(l));
  if (from < 0 || to < 0 || to > footer || !/^ {2}❯( |$)/.test(lines[from + 1])) return null;
  const parts: string[][] = [[]];
  for (const line of lines.slice(top + 2, from)) {
    if (line) parts[parts.length - 1].push(line);
    else parts.push([]);
  }
  // The names of all fields, if there are more, stand further in.
  const said = parts.filter((p) => p.length > 0 && !p.every((l) => /^ {2}|^ ← /.test(l))).map((p) => p.map((l) => l.trim()));
  const own = said.pop();
  if (!own) return null;
  // The name of the field comes before its question.
  const ask = (own.length > 1 ? own.slice(1) : own).join(" ");
  const value = lines.slice(from + 1, to).map((l) => l.replace(/^ {2}❯/, "").trim()).join(" ").trim();
  return {
    ask,
    subject: said.map((p) => p.join(" ")).join("\n\n"),
    options: [value],
    current: 0,
    choice: { notes: [""], checked: null, other: 0, wordsEnd: true, review: false, field: { value, hint: "", list: null } },
  };
}

/** One field of the form Copilot shows with its question tool. */
function copilotChoice(all: string[]): CliQuestion | null {
  const field = copilotField(all);
  if (field) return field;
  const lines = all.filter(Boolean);
  const isRule = (l: string) => /^─{20,}$/.test(l.trim());
  const footer = lastIndex(lines, lines.length - 1, (l) => /^ ↑\/↓ select · /.test(l));
  const end = footer < 0 ? -1 : lines.findIndex((l, i) => i > footer && isRule(l));
  const top = lastIndex(lines, footer - 1, isRule);
  if (end < 0 || top < 0 || lines[top + 1]?.trim() !== "Copilot needs information.") return null;
  const keys = lines.slice(footer, end).map((l) => l.trim()).join(" ");
  if (!/ · enter accept · .*esc cancel$/.test(keys)) return null;
  const several = keys.includes("space toggle");
  // The user's own words are written in a box below.
  const below = lines.slice(end + 1);
  if (below.some((l) => !/^[╻╹┃]/.test(l))) return null;
  const words = below.filter((l) => l.startsWith("┃")).map((l) => l.slice(1).trim()).join(" ").trim();

  const OPTION = several ? /^ (❯ | {2})([•✓]) (\S.*)$/ : /^ (❯ | {2}|✓ )()(\S.*)$/;
  // The name of the field comes before its question and the options. A long option goes on at the
  // edge, where a name could look the same.
  const title = lastIndex(lines, footer - 1, (l) => /^ \S.*:$/.test(l));
  if (title > top + 1 && OPTION.test(lines[title - 1])) return null;
  const from = Math.max(title, top + 1) + 1;
  const first = lines.findIndex((l, i) => i >= from && i < footer && OPTION.test(l));
  if (first < 0) return null;
  const found: RegExpExecArray[] = [];
  const options: string[] = [];
  for (const line of lines.slice(first, footer)) {
    const option = OPTION.exec(line);
    if (option) {
      found.push(option);
      options.push(option[3]);
    } else options[options.length - 1] += ` ${line.trim()}`;
  }
  const current = found.findIndex((m) => m[1].startsWith("❯"));
  if (options.length < 2 || current < 0) return null;
  const last = options.length - 1;
  const other = /^Other \(type your answer( below)?\)$/.test(options[last]) ? last : -1;
  if (other >= 0) options[other] = words === "Type your answer..." ? "" : words;

  // What it wants to know, the names of all fields if there are more, and the field with its question.
  const plain = (part: string[]) => part.filter((l) => !/^ {2}|^ ← /.test(l)).map((l) => l.trim()).join(" ");
  const message = plain(lines.slice(top + 2, title > top + 1 ? title : first));
  // One of several without a question of its own is known by its name.
  const more = title > top + 1 && lines.slice(top + 2, title).some((l) => /^ {2}\S|^ ← /.test(l));
  const ask = (title > top + 1 ? plain(lines.slice(title + 1, first)) : "") || (more ? lines[title].trim().replace(/:$/, "") : message);
  if (!ask) return null;
  return {
    ask,
    subject: message === ask ? "" : message,
    options,
    current,
    choice: { notes: options.map(() => ""), checked: several ? found.map((m) => m[2] === "✓") : null, other, wordsEnd: true, review: false },
  };
}

/** A field of that form that takes words, a number or one of a list. */
function ompField(context: string[], block: string[]): CliQuestion | null {
  const label = block.findIndex((l) => l.startsWith("❯ "));
  const from = block.findIndex((l) => /^ {2}│/.test(l));
  if (label < 0 || from <= label || block.slice(from).some((l) => !/^ {2}│/.test(l))) return null;
  // What the agent wrote above it stands right there, without an empty line.
  const before = block.slice(0, label).map((l) => l.trim()).join(" ");
  const inside = block.slice(from).map((l) => l.slice(3));
  const list = /^ ‹ (.*) › {2}(\d+\/\d+)$/.exec(inside[0]);
  // What it suggests is further in, behind the cursor, or at the right.
  const hint = !list && /^ {2,}\S/.test(inside[0]) ? inside.join(" ").trim() : "";
  const value = list ? list[1] : hint ? "" : inside.map((l) => l.trim()).join(" ").trim();
  return {
    // A star says that it has to be filled in.
    ask: block.slice(label, from).map((l) => l.replace(/^❯ /, "").trim()).join(" ").replace(/ \*$/, ""),
    subject: [...context, before].filter(Boolean).join("\n\n"),
    options: [value],
    current: 0,
    choice: { notes: [""], checked: null, other: 0, wordsEnd: true, review: false, field: { value, hint, list: list ? list[2] : null } },
  };
}

/** The words on a card of omp's deck, which is drawn with a pattern of dots and an edge of other signs. */
function cardWords(row: string): string {
  const parts = row
    .replace(/╭─+╮|│ [^│]+ │|╰─+╯/g, " ") // the stamp on a card that has been answered
    .replace(/^\s*[:;~\-=+*#%.,]+/, "")
    .replace(/[:;~\-=+*#%.,]+\s*$/, "")
    .split(/\s+/)
    .filter(Boolean);
  while (parts.length && /^[.,]+$/.test(parts[0])) parts.shift();
  while (parts.length && /^[.,]+$/.test(parts[parts.length - 1])) parts.pop();
  const words = parts.join(" ");
  return /[^:;~\-=+*#%.,\s]/.test(words) ? words : "";
}

/** One card of the deck omp shows for many questions of the same kind: each is swiped one way or the other. */
function ompDeck(lines: string[]): CliQuestion | null {
  const end = lastIndex(lines, lines.length - 1, (l) => /^╰─{20,}╯$/.test(l.trim()));
  const top = lastIndex(lines, end, (l) => /^╭─ Ask · \d+ of \d+ ─+╮$/.test(l.trim()));
  if (top < 0 || lines.slice(end + 1).filter((l) => l && !RULE.test(l)).length > 3) return null;
  const rows = lines.slice(top + 1, end).map((l) => l.trimEnd().replace(/^\s?│ ?/, "").replace(/\s*│$/, ""));
  const dots = lastIndex(rows, rows.length - 1, (l) => /^\s*[●◉○]( [●◉○])*$/.test(l));
  if (dots < 0) return null;
  const said = rows.slice(dots + 1).map((l) => l.trim()).filter(Boolean).join(" ");
  // The question, then the last answer, then the card.
  const from = rows.findIndex((l) => !l || /^(\s|[♥✕»] )/.test(l));
  const title = rows.slice(0, from).map((l) => l.trim()).join(" ");
  const ask = `${title} (${/(\d+) of (\d+)/.exec(lines[top])!.slice(1).join("/")})`.trim();
  const card = rows.slice(from, dots).filter((l) => !/^[♥✕»] /.test(l));
  const written = card.findIndex((l) => /^\s+✎( |$)/.test(l));
  const words = (written < 0 ? card : card.slice(0, written)).map(cardWords).filter(Boolean);
  const note = written < 0 ? "" : card.slice(written).map((l) => l.trim()).join(" ").replace(/^✎ ?/, "").trim();
  const choice = { checked: null, other: -1, wordsEnd: true, review: false };
  if (said === "⏎ save · blank removes · ⎋ keep") {
    return { ask, subject: words.join("\n"), options: [note], current: 0, choice: { ...choice, notes: [""], other: 0, note: true, field: { value: note, hint: "", list: null } } };
  }
  if (said === "⏎ send · ↓ back") {
    // Between "That's every card" and the keys, which are written on the card too.
    const sum = words.find((l) => /^\d+ \S/.test(l));
    return sum ? { ask: title, subject: sum, options: ["Send", "Back"], current: 0, choice: { ...choice, notes: ["", ""], review: true, keys: ["enter", "down"] } } : null;
  }
  const found = /^← (.+) · → (.+) · ↑ note · s skip( · ↓ back)?$/.exec(said);
  // A card on its way in shows nothing yet.
  if (!found || words.length === 0) return null;
  const keys: DeckKey[] = ["right", "left", "skip", "up", ...(found[3] ? (["down"] as const) : [])];
  return {
    ask,
    subject: [...words, ...(note ? [`✎ ${note}`] : [])].join("\n"),
    options: [found[2], found[1], "Skip", "Note", "Back"].slice(0, keys.length),
    current: 0,
    choice: { ...choice, notes: keys.map(() => ""), keys },
  };
}

/** The question that is open in the form omp shows with its question tool. */
function ompChoice(lines: string[]): CliQuestion | null {
  const deck = ompDeck(lines);
  if (deck) return deck;
  const end = lastIndex(lines, lines.length - 1, (l) => /^╰─{20,}╯$/.test(l.trim()));
  const top = lastIndex(lines, end, (l) => /^╭─ Ask( · \d+ of \d+ answered)? ─+╮$/.test(l.trim()));
  if (top < 0 || lines.slice(end + 1).filter((l) => l && !RULE.test(l)).length > 3) return null;
  // Only its own frame: an empty field is a bar and nothing else.
  let form = lines.slice(top + 1, end).map((l) => l.trimEnd().replace(/^\s?│ ?/, "").replace(/\s*│$/, ""));
  // A form with more than fits has a bar at its right that says which part is shown.
  const scrolls = form.length > 3 && form.every((l) => /[█│]$/.test(l)) && form.some((l) => l.endsWith("█"));
  const above = scrolls && !form[0].endsWith("█");
  const below = scrolls && !form[form.length - 1].endsWith("█");
  if (scrolls) form = form.map((l) => l.replace(/\s*[█│]$/, ""));
  const cut = below && Boolean(form[form.length - 1].trim());
  const blocks: string[][] = [[]];
  for (const line of form) {
    if (line.trim()) blocks[blocks.length - 1].push(line);
    else if (blocks[blocks.length - 1].length) blocks.push([]);
  }
  if (!blocks[blocks.length - 1].length) blocks.pop();
  const submit = /^[❯ ] Submit$/.test(blocks[blocks.length - 1]?.join("\n") ?? "") ? blocks.pop()![0] : null;
  if (!submit && !below) return null;
  // Questions that are answered, or come later, take two lines or so.
  const closed = (block: string[]) => /^[✓○] /.test(block[0]);
  if (submit === "❯ Submit") {
    const answers = blocks.filter(closed).flat().join("\n");
    return answers ? { ask: "", subject: above ? `…\n${answers}` : answers, options: ["Submit"], current: 0, choice: { notes: [""], checked: null, other: -1, wordsEnd: true, review: true } } : null;
  }
  const OPTION = /^(❯ | {2})([○◉☐☑]) (\S.*)$/;
  const open = blocks.filter((b) => b.some((l) => OPTION.test(l)));
  const field = blocks.filter((b) => b.some((l) => /^❯ [^○◉☐☑]/.test(l)));
  if (field.length + open.length !== 1) return null;
  const at = blocks.indexOf((field[0] ?? open[0]));
  // Options or words that are out of view could be missed.
  if (cut && at === blocks.length - 1) return null;
  const context = blocks.slice(0, at).filter((b) => !closed(b) && !b.some((l) => /^ {3}/.test(l))).map((b) => b.map((l) => l.trim()).join(" "));
  if (field.length) return ompField(context, field[0]);
  if (above && at === 0) return null;
  const first = open[0].findIndex((l) => OPTION.test(l));
  // A box to check that stands alone is a question of its own.
  const lone = first === 0 && open[0].every((l) => !/^(❯ | {2})[○◉]/.test(l));
  const ask = open[0].slice(0, first).map((l) => l.trim()).join(" ");
  const options: string[] = [];
  const marks: string[] = [];
  let current = -1;
  for (const line of open[0].slice(first)) {
    const found = OPTION.exec(line);
    if (found) {
      if (found[1].startsWith("❯")) current = options.length;
      marks.push(found[2]);
      options.push(found[3]);
    } else if (/^ {4}\S/.test(line)) options[options.length - 1] += ` ${line.trim()}`;
    else return null;
  }
  const several = marks.some((m) => /[☐☑]/.test(m));
  if ((!lone && (!ask || options.length < 2)) || current < 0 || (several && marks.some((m) => /[○◉]/.test(m)))) return null;
  const last = options.length - 1;
  const own = /^Other: *(.*)$/.exec(options[last]);
  if (own) options[last] = own[1] === "type your own" ? "" : own[1];
  return {
    ask,
    subject: context.join("\n\n"),
    options,
    current,
    choice: { notes: options.map(() => ""), checked: several ? marks.map((m) => m === "☑") : null, other: own ? last : -1, wordsEnd: true, review: false, ...(lone ? { optional: true } : {}) },
  };
}

/** What Antigravity asks: before a command, before a change, or with its question tool. */
function readAgy(lines: string[]): CliQuestion | null {
  const said = lines.flatMap((l, i) => (l && !/^esc disabled\b/.test(l) ? [i] : []));
  // In a narrow terminal the keys go on in the next lines.
  const keysEnd = said[said.length - 2] ?? -1;
  let keysAt = keysEnd;
  while (keysAt > keysEnd - 3 && !lines[keysAt]?.trim().startsWith("↑/↓ navigate · ") && /^ {2}\S/.test(lines[keysAt - 1] ?? "")) keysAt--;
  const keys = lines.slice(keysAt, keysEnd + 1).map((l) => l.trim()).join(" · ");
  const field = keys === "enter submit · esc back";
  if (!/^esc to cancel(\s{2,}|$)/.test(lines[said[said.length - 1]] ?? "") || !(field || keys.startsWith("↑/↓ navigate · "))) return null;
  // Were it there twice, one could be part of a command and hide the rest of it.
  const tops = lines.flatMap((l, i) => (/^─{20,}$/.test(l) && /^(Command|Pending edit|Question)$/.test(lines[i - 1] ?? "") ? [i] : []));
  if (tops.length !== 1) return null;
  const top = tops[0];
  const tool = lines[top - 1] === "Question";

  const OPTION = /^(?:(>) | {2})(\d+)\. (?:\[(.)\] )?(.+)$/;
  const fieldAt = field ? lastIndex(lines, keysAt, (l) => l.trim() === "Your answer:") : keysAt;
  const start = lastIndex(lines, fieldAt - 1, (l) => OPTION.exec(l)?.[2] === "1");
  if (start <= top) return null;
  const options: string[] = [];
  const checked: (boolean | null)[] = [];
  let current = -1;
  for (const line of lines.slice(start, fieldAt)) {
    if (!line) continue;
    const found = OPTION.exec(line);
    if (found) {
      if (Number(found[2]) !== options.length + 1) return null;
      if (found[1]) current = options.length;
      options.push(found[4]);
      checked.push(found[3] === undefined ? null : found[3] !== " ");
    } else options[options.length - 1] += ` ${line.trim()}`;
  }
  if (options.length < 2 || current < 0) return null;

  const head = lines.slice(top + 1, start);
  if (!tool) {
    while (head.length && !head[head.length - 1]) head.pop();
    const ask = head.pop() ?? "";
    const shown = head.map((l) => l.trimEnd()).join("\n").trim();
    return /^(Run this command|Accept this file edit)\?$/.test(ask) && shown ? { ask, subject: shown, options, current } : null;
  }
  const ask = /^Question \d+\/\d+: (.+)$/.exec(head.map((l) => l.trim()).filter(Boolean).join(" "))?.[1];
  const last = options.length - 1;
  if (!ask || options[last] !== "Write-in...") return null;
  const several = checked.some((c) => c !== null);
  if (several && (field || !/ space toggle · enter submit/.test(keys))) return null;
  options[last] = (field && lines.slice(fieldAt + 1, keysAt).map((l) => l.trim()).filter(Boolean).join(" ")) || "";
  return {
    ask,
    subject: "",
    options,
    current,
    choice: { notes: options.map(() => ""), checked: several ? checked : null, other: several ? -1 : last, wordsEnd: true, review: false, ...(several ? { enterSends: true } : { writing: field }) },
  };
}

/**
 * The question at the end of the screen, or null when it is not exactly of a known shape: some
 * choices take text or allow several, and a cut-off command must not be approved unseen.
 */
export function readQuestion(screen: string, cli: ReplyCli): CliQuestion | null {
  const lines = screen.split("\n").map((l) => l.trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  if (cli === "agy") return readAgy(lines);
  const choice = cli === "claude" ? claudeChoice(lines) : cli === "copilot" ? copilotChoice(lines) : cli === "omp" ? ompChoice(lines) : null;
  if (choice) return choice;
  const text = lines.map((l) => bare(l).trim());
  const footer = lastIndex(text, text.length - 1, (l) => FOOTERS[cli].test(l));
  // omp keeps its input box below the question.
  if (footer < 0 || text.slice(footer + 1).filter((l) => l && !RULE.test(l)).length > (cli === "omp" ? 3 : 0)) return null;

  // Copilot has no room for all of it and approves nothing before the user has seen the rest.
  if (cli === "copilot" && /\bview \d+ more to approve\b/.test(text.slice(Math.max(0, footer - 2), footer + 1).join(" "))) return null;

  const asks = cli === "omp" ? lines.map((l) => l.trim()) : text;
  const askAt = lastIndex(asks, footer, (l) => ASKS[cli].test(l));
  const markAt = lastIndex(text, footer, (l) => MARKED.test(l));
  if (askAt < 0 || markAt < askAt) return null;

  const options: string[] = [];
  let current = -1;
  let first = -1;
  if (cli === "omp") {
    for (let i = markAt; i > askAt && !text[i].startsWith("Command:"); i--) first = i;
    for (let i = first; i < footer; i++) {
      if (!text[i] || RULE.test(text[i])) continue;
      if (MARKED.test(text[i])) current = options.length;
      options.push(text[i].replace(MARKED, ""));
    }
    // Not lines of a long command.
    if (options[0] !== "Approve") return null;
  } else {
    // A command may hold lines that look like a question or choices; the real ones come last.
    if (cli === "codex" && text.filter((l) => ASKS.codex.test(l)).length > 1) return null;
    const start = lastIndex(text, footer, (l) => /^([❯›]\s+)?1\. /.test(l));
    if (start < askAt) return null;
    for (let i = start; i < footer; i++) {
      const found = /^([❯›]\s+)?(\d+)\. (.+)$/.exec(text[i]);
      if (found && Number(found[2]) === options.length + 1) {
        if (first < 0) first = i;
        if (found[1]) current = options.length;
        options.push(found[3]);
      } else if (first >= 0 && text[i]) {
        // The rest of a long option.
        options[options.length - 1] += ` ${text[i]}`;
      }
    }
  }
  if (options.length < 2 || current < 0) return null;

  let subject: string[];
  if (cli === "codex" || cli === "omp") {
    subject = lines.slice(askAt + 1, first);
  } else {
    // Everything from the line drawn above the question.
    const top = lastIndex(lines, askAt, (l) => (cli === "claude" ? /^─{20,}$/ : /^╭─{20,}╮$/).test(l.trim()));
    if (top < 0) return null;
    subject = lines.slice(top + 1, askAt);
  }
  const shown = subject
    .map(bare)
    .map((l) => (RULE.test(l) ? "" : l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n");
  const indent = Math.min(...shown.filter(Boolean).map((l) => l.search(/\S/)));
  const what = shown.map((l) => l.slice(indent)).join("\n").trim();
  if (!what || (cli === "omp" && what.endsWith("…"))) return null;
  const ask = cli === "omp" ? ASKS.omp.exec(asks[askAt])![1] : text[askAt];
  const written = cli === "omp" && /⏎ deny and send .*⌃Q approve/.test(text[footer]);
  return { ask, subject: what, options, current, ...(written && { written }) };
}

export function sameQuestion(a: CliQuestion | null, b: CliQuestion | null): boolean {
  // The user's own words take the place of the option they are written in.
  const options = (q: CliQuestion) => q.options.map((o, i) => (i === q.choice?.other ? "" : o)).join("\n");
  if (a === null || b === null || a.ask !== b.ask || options(a) !== options(b)) return false;
  // What stands around a choice may scroll out of view on the way. What asks for permission must be the same.
  return a.subject === b.subject || Boolean(a.choice && b.choice && !a.choice.review && !b.choice.review);
}

export type Key = DeckKey | "space" | "erase" | "approve";
interface QuestionTerminal {
  read: () => CliQuestion | null;
  press: (key: Key) => Promise<void>;
}
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Moves the mark to an option, one step at a time. False if the terminal shows anything else on the way. */
async function moveTo(question: CliQuestion, index: number, terminal: QuestionTerminal, wait: typeof pause): Promise<boolean> {
  let now = terminal.read();
  if (!sameQuestion(question, now)) return false;
  while (now!.current !== index) {
    const next: number = now!.current + (index > now!.current ? 1 : -1);
    // The first ones only move the cursor through what is written.
    for (let n = 0; question.written && n < 12 && now?.current !== next; n++) {
      await terminal.press(index > now!.current ? "down" : "up");
      await wait(400);
      now = terminal.read();
      if (!sameQuestion(question, now)) return false;
    }
    if (question.written) {
      // One that comes late would move it once more.
      await wait(400);
      now = terminal.read();
      if (!sameQuestion(question, now) || now!.current !== next) return false;
      continue;
    }
    await terminal.press(index > now!.current ? "down" : "up");
    for (let i = 0; i < 40 && now?.current !== next; i++) {
      await wait(50);
      now = terminal.read();
      // A screen that is half drawn is read again.
      if (now && !sameQuestion(question, now)) return false;
    }
    if (now?.current !== next) return false;
  }
  return true;
}

/**
 * Chooses an option the way the user would: moves to it, sees that the terminal marks it, then
 * presses Enter, or Space where several may be chosen. Returns false, without that key, if the
 * terminal shows anything else on the way.
 */
export async function chooseOption(question: CliQuestion, index: number, terminal: QuestionTerminal, wait = pause): Promise<boolean> {
  const key = question.choice?.keys?.[index];
  if (key) {
    if (!sameQuestion(question, terminal.read())) return false;
    await terminal.press(key);
    return true;
  }
  if (question.written && question.options[index] === "Approve") {
    if (!sameQuestion(question, terminal.read())) return false;
    await terminal.press("approve");
    return true;
  }
  // Space would be written into the user's own words there.
  if (question.choice?.checked && index === question.choice.other) return false;
  // An arrow would move in the field there.
  if (question.choice?.writing) return false;
  if (question.choice?.enterSends && question.choice.checked?.[index] === null) {
    const at = question.choice.checked[question.current] === null ? 0 : question.current;
    if (!(await moveTo(question, at, terminal, wait))) return false;
    await terminal.press("enter");
    return true;
  }
  if (!(await moveTo(question, index, terminal, wait))) return false;
  await terminal.press(typeof question.choice?.checked?.[index] === "boolean" ? "space" : "enter");
  return true;
}

/** Answers with all that is chosen where several may be. */
export async function submitChosen(question: CliQuestion, terminal: QuestionTerminal, wait = pause): Promise<boolean> {
  const checked = question.choice?.checked ?? [];
  const line = checked.indexOf(null);
  if (line >= 0) return chooseOption(question, line, terminal, wait);
  // Enter on one that is chosen takes them all, and nothing else.
  const chosen = question.choice?.optional && !checked.includes(true) ? question.current : checked.indexOf(true);
  if (chosen < 0 || !(await moveTo(question, chosen, terminal, wait))) return false;
  if (terminal.read()?.choice?.checked?.[chosen] !== checked[chosen]) return false;
  await terminal.press("enter");
  return true;
}

/** Goes to the one before or after in a field with a list. */
export async function stepField(question: CliQuestion, by: 1 | -1, terminal: QuestionTerminal): Promise<boolean> {
  if (!question.choice?.field?.list || !sameQuestion(question, terminal.read())) return false;
  await terminal.press(by > 0 ? "right" : "left");
  return true;
}

/** Fills in a field and sends it, once the terminal shows exactly that. */
export async function answerField(
  question: CliQuestion,
  words: string,
  terminal: QuestionTerminal & { type: (text: string) => Promise<void> },
  wait = pause
): Promise<boolean> {
  const field = question.choice?.field;
  const plain = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
  const holds = () => {
    const now = terminal.read();
    return now && sameQuestion(question, now) ? (now.choice?.field?.value ?? null) : null;
  };
  const until = async (right: (value: string) => boolean) => {
    for (let i = 0; i < 40; i++) {
      const value = holds();
      if (value !== null && right(value)) return true;
      await wait(50);
    }
    return false;
  };
  if (!field || holds() !== field.value) return false;
  const text = words.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (!field.list && plain(text) !== plain(field.value)) {
    // More than one round when it holds more than it shows.
    for (let left = 0; left < 20 && holds(); left++) {
      const before = holds()!;
      for (const _ of before) await terminal.press("erase");
      if (!(await until((v) => v !== before))) return false;
    }
    if (holds() !== "") return false;
    if (text) await terminal.type(text);
    // A long answer is shown from where it still fits.
    if (!(await until((v) => (text ? v !== "" && plain(text).endsWith(plain(v)) : v === "")))) return false;
  }
  await terminal.press("enter");
  return true;
}

/**
 * Answers in the user's own words. They are sent once the terminal shows exactly them; in Claude Code
 * they only join the others where several may be chosen.
 */
export async function answerInWords(
  question: CliQuestion,
  words: string,
  terminal: QuestionTerminal & { type: (text: string) => Promise<void> },
  wait = pause
): Promise<boolean> {
  const at = question.choice?.other ?? -1;
  const text = words.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (at < 0 || !text || !(await moveTo(question, at, terminal, wait))) return false;
  if (question.choice?.writing !== undefined && !terminal.read()?.choice?.writing) {
    await terminal.press("enter");
    for (let i = 0; i < 40 && !terminal.read()?.choice?.writing; i++) await wait(50);
    const opened = terminal.read();
    if (!opened?.choice?.writing || !sameQuestion(question, opened)) return false;
  }
  // Something is written there already, in the terminal.
  if (terminal.read()?.options[at] !== "") return false;
  await terminal.type(text);
  const plain = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
  for (let i = 0; i < 40; i++) {
    await wait(50);
    const now = terminal.read();
    if (!now || !sameQuestion(question, now) || now.current !== at) continue;
    if (plain(now.options[at] + now.choice!.notes[at]) !== plain(text)) continue;
    if (question.choice!.wordsEnd) await terminal.press("enter");
    return true;
  }
  return false;
}
