import { readQuestion } from "./cliQuestion";
import { offersOf, type ListAction, type TerminalHint } from "./listHints";
import { isCutOff, listIsOpen, popupText, type ReplyCli } from "./terminalText";

export interface ListItem {
  label: string;
  note: string;
  /** Whether it is on, where each can be switched. */
  checked: boolean | null;
  /** The one in use now. */
  used: boolean;
}

/** A list, a settings page or a page to read that a CLI opened after a command, in its own words. */
export interface CliList {
  /** A page to read can only be closed. Any other page is left to the terminal. */
  kind: "list" | "scale" | "text" | "read" | "other";
  title: string;
  /** What it says above the choices. For a page to read, all of it. */
  about: string;
  /** What it says below the choices, such as what is set now. */
  after?: string;
  /** Empty for a page to read. */
  items: ListItem[];
  /** The item Enter would choose now, or -1. */
  current: number;
  /** There are more items than the terminal shows. */
  above: boolean;
  below: boolean;
  /** Steps that the left and right arrows go through, such as how much to think. */
  scale: { steps: string[]; current: number; /** Those already set, which Enter would take back. */ set?: boolean[] } | null;
  /** The one line that the arrows change where the steps are not all shown. */
  adjust: string | null;
  /** What stands where the user writes something. */
  field: string | null;
  keys: { enter: boolean; space: boolean; session: boolean; save: boolean; /** Leaving the page keeps what was switched. */ escSaves: boolean };
  /** What else it can do, such as showing the conversations of all projects. */
  actions: ListAction[];
  /** What it can do only in the terminal. */
  terminalOnly: TerminalHint[];
}
type Page = Omit<CliList, "actions" | "terminalOnly">;

/** A line drawn between groups of choices. */
const LINE = "\u0000";
const RULE = /^[\s─╌━▔▄▀╭╮╰╯├┤│┃╹╻┴┬]*$/;
const MARK = /^(\s*)([❯›])(\s+)(?:✔ )?(?=\S)/;
/** The keys at the bottom: parts such as "enter to save" with dots between them. */
const KEY = /(?:^|[\s[])(?:↑\/↓|↑↓|←\/→|esc|⎋|⏎|enter|space|tab|⇥|ctrl\+\w|⌃\w|shift\+tab|\d-\d|PgUp\/PgDn|[a-z?/])\s+(?:to\s+)?\p{L}/iu;

/** Without a frame at both sides, or the edge Copilot draws at the right. */
function bare(line: string): string {
  let text = line.trimEnd();
  if (/^\s?[│┃]/.test(text) && /[│┃]$/.test(text)) text = text.replace(/^\s?[│┃]/, " ").replace(/\s*[│┃]$/, "");
  return text.replace(/\s*[┃█]$/, "");
}

/** Questions a CLI asks before it starts. They are as long as they are here, so none can be read cut off. */
export const START_QUESTION = /^(?:Trust this folder\?|Folder access|Confirm folder trust|Make auto mode your default permission mode\?)$/;
/** A question for permission must be read whole, which `readQuestion` sees to. */
const PERMISSION = /^\s*(?:Do you want to|Would you like to) .+\?$|^\s*╭─ (?:Allow tool:|Ask)|Copilot needs information\./m;

const lastIndex = <T>(all: T[], from: number, test: (item: T) => boolean) => {
  for (let i = from; i >= 0; i--) if (test(all[i])) return i;
  return -1;
};

/** Where the list begins. Above it is the conversation, whose lines can look like choices too. */
function startOf(lines: string[], footer: number, cli: ReplyCli): { start: number; title: string; said?: string } | null {
  if (cli === "claude") {
    const top = lastIndex(lines, footer, (l) => /^▔{20,}$/.test(l.trim()));
    // The box to write in and questions for permission are drawn with another line.
    if (top >= 0) return lines.slice(top + 1, footer + 1).some((l) => /^─{20,}$/.test(l.trim())) ? null : { start: top + 1, title: "" };
    const rule = lastIndex(lines, footer, (l) => /^─{20,}$/.test(l.trim()));
    // The questions before the start have another line above them, as those for permission do.
    // In a narrow terminal the question takes two lines.
    let end = rule + 1;
    while (end <= footer && lines[end].trim()) end++;
    const asked = lines.slice(rule + 1, end).map((l) => l.trim());
    for (let n = 1; rule >= 0 && n <= Math.min(3, asked.length); n++) {
      const title = asked.slice(0, n).join(" ");
      if (START_QUESTION.test(title)) return n === 1 ? { start: rule + 1, title: "" } : { start: rule + 1 + n, title };
    }
    return /^\s+Settings\s{2,}/.test(lines[0] ?? "") ? { start: 0, title: "" } : null;
  }
  const frame = lastIndex(lines, footer, (l) => /^\s?╭─.*─╮$/.test(l.trim()));
  if (cli === "omp") return frame < 0 ? null : { start: frame + 1, title: /^╭─+ (.+?) ─+╮$/.exec(lines[frame].trim())?.[1] ?? "" };
  if (cli === "copilot") {
    // The folder has a frame of its own inside.
    if (frame > 1 && START_QUESTION.test(bare(lines[frame - 2]).trim())) return { start: frame - 2, title: "" };
    if (frame >= 0 && !lines.slice(frame, footer + 1).filter(Boolean).slice(0, -1).some((l) => /^\s?╰─/.test(l))) return { start: frame + 1, title: "" };
    const rule = lastIndex(lines, footer, (l) => /^─{20,}$/.test(l));
    // The conversation has an edge at its right, and a list below it does not.
    const edge = lastIndex(lines, footer, (l) => /┃$/.test(l));
    // Its models and its help scroll, so they have the edge themselves.
    let own = edge;
    if (edge > rule && lines.slice(edge + 1, footer + 1).every((l) => RULE.test(l) || /^\s*❯\s+Search /.test(l))) {
      while (own > 0 && /┃$/.test(lines[own - 1])) own--;
      // What it says about the list stands between a line and the part that scrolls.
      const said = rule >= 0 && own - rule <= 8 ? lines.slice(rule + 1, own).map((l) => l.trim()).filter(Boolean).join("\n") : "";
      return { start: own, title: "", said };
    }
    // The conversation is one step further in than the name of a list.
    const name = lastIndex([...lines.keys()], footer, (i) => /^\p{L}/u.test(lines[i]) && lines.slice(i + 1, i + 3).some((n) => /^[❯ ] 1\. /.test(n)));
    if (Math.max(rule, edge, name - 1) >= 0) return { start: Math.max(rule, edge, name - 1) + 1, title: "" };
    // In a short conversation nothing scrolls, so there is no edge. A list without numbers is known by
    // its name and its headings, which stand further out than all that was said.
    let top = footer;
    while (top > 0 && !/^ \S/.test(lines[top - 1])) top--;
    while (top < footer && !lines[top].trim()) top++;
    if (/^\p{L}/u.test(lines[top] ?? "") && lines.slice(top, footer).some((l) => /^❯ \S/.test(l))) return { start: top, title: "" };
    return frame >= 0 ? null : { start: 0, title: "" };
  }
  let said = lastIndex(lines, footer, (l) => /^[•■] |^\s+Worked for .+ • |^\s+permissions: /.test(l));
  // A long line goes on below.
  while (said >= 0 && said < footer && lines[said]) said++;
  return { start: said + 1, title: "" };
}

/** The first line of the page a CLI shows, below the conversation. */
export function pageStart(lines: string[], cli: ReplyCli): number {
  // The settings of Copilot have a line between two panes, and the whole screen.
  const edge = lines.find((l) => /\S.*┃$/.test(l))?.length ?? 0;
  if (cli === "copilot" && edge > 0 && lines.some((l) => l[edge - 1] === "│" && l.length > edge)) return 0;
  const start = startOf(lines, lastIndex(lines, lines.length - 1, (l) => !RULE.test(l)), cli)?.start ?? 0;
  // The frame of omp has the name of the page in it.
  return cli === "omp" ? Math.max(0, start - 1) : start;
}

/** Where the keys at the bottom begin. They take two lines or three in a narrow terminal. */
function footerOf(lines: string[]): number {
  let footer = lines.length;
  while (footer > 0 && lines.length - footer < 4 && !RULE.test(bare(lines[footer - 1])) && (footer === lines.length || KEY.test(bare(lines[footer - 1])))) footer--;
  return footer;
}
const pageLines = (screen: string, cli: ReplyCli): string[] => {
  const lines = ((cli === "codex" && popupText(screen)) || screen).split("\n").map((l) => l.trimEnd());
  while (lines.length && RULE.test(lines[lines.length - 1])) lines.pop();
  // Copilot draws a line at the left of a list that scrolls.
  if (cli === "copilot") {
    const side = lines.findIndex((l) => /^ ┃ ❯ /.test(l));
    if (side >= 0) {
      let i = side;
      while (/^ ┃ /.test(lines[i - 1] ?? "")) i--;
      for (; /^ ┃ /.test(lines[i] ?? ""); i++) lines[i] = lines[i].replace("┃", " ");
    }
  }
  return lines;
};

export function readList(screen: string, cli: ReplyCli): CliList | null {
  const page = readPage(screen, cli);
  if (!page) return null;
  if (page.kind === "other" || START_QUESTION.test(page.title)) return { ...page, actions: [], terminalOnly: [] };
  const lines = pageLines(screen, cli);
  const footer = footerOf(lines);
  const offers = offersOf(cli, lines.slice(footer).map(bare), lines.slice(startOf(lines, footer - 1, cli)?.start ?? footer));
  // The subagents of Copilot say in a column of their own whether they are on, which is not read. A press
  // opens them, so what the space key does is left to the terminal and named.
  if (page.kind === "list" && page.keys.space && page.keys.enter && page.items.length > 0 && page.items.every((i) => i.checked === null)) {
    page.keys = { ...page.keys, space: false };
    offers.terminalOnly.push({ key: "space", ko: "켜고 끄기", en: "turn on or off" });
  }
  return { ...page, ...offers };
}

function readPage(screen: string, cli: ReplyCli): Page | null {
  // The search in the commands of Codex, and the page with the whole conversation, are no lists.
  if (!listIsOpen(screen) || (cli === "codex" && /· full transcript ·/.test(screen.trimEnd().split("\n").slice(-2).join(" ")))) return null;
  if (readQuestion(screen, cli)) return null;
  if (cli === "copilot" && isCutOff(screen)) {
    return { kind: "other", title: "", about: "", items: [], current: -1, above: false, below: false, scale: null, adjust: null, field: null, keys: { enter: false, space: false, session: false, save: false, escSaves: false } };
  }
  const lines = pageLines(screen, cli);
  let footer = footerOf(lines);
  // A page that goes on below shows its keys only at the end.
  const goesOn = cli === "claude" && /\s{3}↓$/.test(lines[lines.length - 1] ?? "");
  if (goesOn) footer = lines.length;
  else if (footer === lines.length) return null;
  const keys = lines.slice(footer).map((l) => bare(l).trim()).join(" ");
  const from = startOf(lines, footer - 1, cli);
  if (!from || PERMISSION.test(lines.slice(Math.max(0, from.start - 1)).map((l) => bare(l)).join("\n")) || PERMISSION.test(lines[from.start - 1] ?? "")) return null;
  // Two lists side by side: the one with the mark is in use.
  const roles = cli === "omp" ? /^│ (\S+) → (.*?)\s*…?\s*│$/.exec(lines[lines.length - 1]) : null;
  if (roles) {
    const steps = [...roles[2].matchAll(/\[ (.+?) \]|\S+(?: \S+)*/g)];
    const plain = (s: string) => s.replace(/^● /, "").replace(/ ✓$/, "");
    return {
      kind: "scale",
      title: roles[1],
      about: "",
      items: [],
      current: -1,
      above: false,
      below: false,
      scale: { steps: steps.map((m) => plain(m[1] ?? m[0])), current: steps.findIndex((m) => m[1] !== undefined), set: steps.map((m) => / ✓$/.test(m[1] ?? m[0])) },
      adjust: null,
      field: null,
      keys: { enter: true, space: false, session: false, save: true, escSaves: false },
    };
  }
  const middle = cli === "omp" && from.start > 0 ? lines[from.start - 1].indexOf("┬") : -1;
  let rows = lines.slice(from.start, footer);
  let bar = "";
  /** The models of omp are in the right of two panes. Without a bar beside them all are shown. */
  let right = false;
  if (middle > 0) {
    from.title = "Models";
    rows = rows.filter((l) => !/^├/.test(l));
    const side = rows.some((l) => /^\s*❯/.test(l.slice(middle + 1))) ? 1 : 0;
    right = side === 1;
    // The icons of omp can move the edge by one, so that two lines stand there.
    if (side) bar = rows.map((l) => /([█│])\s*│+$/.exec(l.slice(middle + 1))?.[1] ?? " ").join("").trim();
    rows = rows.map((l) => (side ? l.slice(middle + 1).replace(/\s*[█│]?\s*│+$/, "") : l.slice(1, middle)).trimEnd());
  }
  // The conversations of omp have the bar inside the frame.
  if (cli === "omp" && middle < 0 && rows.some((l) => /█\s*│$/.test(l))) {
    const inside = /(\S.*)([█│])(\s*│)$/;
    bar = rows.map((l) => inside.exec(l)?.[2] ?? " ").join("").trim();
    rows = rows.map((l) => l.replace(inside, "$1 $3"));
  }
  const body = rows.map(bare).map((l) => (/^\s*─{10,}$/.test(l) ? LINE : RULE.test(l) ? "" : l));
  while (body.length && body[0] === LINE) body.shift();
  while (body.length && !body[0]) body.shift();
  while (body.length && !body[body.length - 1]) body.pop();

  // Claude Code says at both ends how many there are beyond, or puts an arrow where the mark would stand.
  const beyond = { above: false, below: false };
  if (cli === "claude") {
    const at = body.find((l) => MARK.test(l))?.search(/❯/) ?? -1;
    body.forEach((l, i) => {
      const count = /^\s*([↑↓]) \d+ more$/.exec(l)?.[1];
      const arrow = count ?? (at >= 0 && /^[↑↓] \S/.test(l.slice(at)) && !l.slice(0, at).trim() ? l[at] : null);
      if (!arrow) return;
      beyond[arrow === "↑" ? "above" : "below"] = true;
      body[i] = count ? "" : `${l.slice(0, at)} ${l.slice(at + 1)}`;
    });
  }
  // Copilot does not say where in it the terminal is.
  if (cli === "copilot" && /^ ┃ ❯ /m.test(screen)) beyond.above = beyond.below = true;

  // The models of Copilot are a table. The names of its columns and of its groups stand between the
  // choices, and those that can't be used come last. The part that scrolls has a bar at its right.
  const models = cli === "copilot" && body.some((l) => /^\s*❯\s+Search models/.test(l));
  if (models) {
    from.title = "Select model";
    const end = body.findIndex((l) => /^\s*(?:Unavailable models$|❯\s+Search models)/.test(l));
    const rows = body.splice(0).slice(0, end);
    const place = rows.find((l) => MARK.test(l))?.search(/❯/) ?? 0;
    body.push(...rows.filter((l) => /^[❯ ] \S/.test(l.slice(place)) && !/^\s*(?:Recent|Local and self-hosted|Recommended|New|Other) models$/.test(l)));
    const usable = lines.some((l) => /^\s*Unavailable models\b/.test(l));
    beyond.below ||= !usable && lines.some((l) => /^\s*❯ .*┃$/.test(l));
    // It starts to move only when the mark is further down than this.
    beyond.above ||= body.findIndex((l) => MARK.test(l)) > 2 && lines.some((l) => /^\s*❯ .*┃$/.test(l));
  }

  const list: Page = {
    kind: "list",
    title: from.title,
    about: "",
    items: [],
    current: -1,
    above: false,
    below: false,
    scale: null,
    adjust: null,
    field: null,
    keys: {
      enter: /(?:\benter(?:\/space)?|⏎)\s+(?:to\s+)?(?:select|save|confirm|apply|resume|open|continue|choose|view|default|models|assign)|⏎\/→ models/i.test(keys),
      space: /\bspace\s+(?:to\s+)?(?:toggle|on\/off)|enter\/space to toggle|enter toggle/i.test(keys),
      session: /\bs (?:to use this session only|session)\b/.test(keys),
      save: /\benter (?:(?:to )?save|default)\b/.test(keys),
      escSaves: /\besc save & close\b/.test(keys),
    },
  };
  // The place in the list goes on with the mark, and is no other list.
  const place = cli === "claude" ? / \((\d+) of (\d+)\)$/.exec(body[0]?.trim() ?? "") : null;
  if (!list.title && body.length) list.title = body.shift()!.trim().split(/\s{2,}/)[0].replace(/ \(\d+ of \d+\)$/, "");
  while (body.length && !body[0]) body.shift();
  // Some of its answers are out of view.
  if (cli === "copilot" && START_QUESTION.test(list.title) && /\bto scroll\b/.test(keys)) return { ...list, kind: "other" };

  /** What stands below the choices, such as what is set now or a warning. Not the sample code of /theme. */
  const below = (rows: string[]) => {
    const said = rows.map((l) => (l === LINE ? "" : l.trim())).filter((l) => l && !/^─|^\d+\s+\S|^Syntax theme:|^[↑↓]|←\/→ to adjust$|\bto (?:toggle|enable|disable)\b|^Unavailable\b|^(?:⌕|❯|>)/.test(l));
    return said.length > 0 && said.length <= 6 ? said.join("\n") : undefined;
  };
  const at = body.findIndex((l, i) => /^\s*[─━]*▲[─━]*/.test(l) && /\S\s{2,}\S/.test(body[i + 1] ?? ""));
  if (at >= 0) {
    // The mark is above one of the names, or next to it.
    const mark = body[at].indexOf("▲");
    const track = /[─━]*▲[─━]*/.exec(body[at])!;
    const names = [...body[at + 1].matchAll(/\S+(?: \S+)*/g)].filter((m) => m.index <= track.index + track[0].length);
    const middle = names.map((m) => Math.abs(m.index + m[0].length / 2 - mark));
    list.scale = { steps: names.map((m) => m[0]), current: middle.indexOf(Math.min(...middle)) };
    list.kind = "scale";
    // Above the steps stand the names of both ends, or what is set now.
    list.about = body.slice(0, Math.max(0, /^\s*\S[^:]*: \S/.test(body[at - 1] ?? "") ? at : at - 1)).map((l) => l.trim()).join("\n").trim();
    list.after = below(body.slice(at + 2));
    return list;
  }

  /** Not how to search with the keyboard, which goes to the terminal. */
  const HINT = /^\s*(?:⌕ .*|Type to (?:search|filter)\b.*|🔍 >.*|Kind: ◀.*|>)$/;
  // Claude Code writes the folder and the branch that are searched right below.
  const text = (rows: string[]) => rows.filter((l, i) => !HINT.test(l) && !(l && /^\s*⌕ /.test(rows[i - 1] ?? ""))).map((l) => (l === LINE ? "" : l)).join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
  const write = cli === "claude" ? /^\s*> (.*)$/ : cli === "codex" ? /^› (.*)$/ : cli === "omp" ? /^\s*Path:\s?(.*)$/ : null;
  const box = write && /\benter (?:to add|submit)\b|⏎ confirm/.test(keys) ? lastIndex(body, body.length - 1, (l) => write.test(l)) : -1;
  if (box >= 0) {
    list.kind = "text";
    list.field = write!.exec(body[box])![1].trim();
    list.about = text(body.slice(0, box)).trim();
    return list;
  }
  // Copilot has a box to search in below its models. Those that can't be used come last.
  const search = cli === "copilot" && !models ? body.findIndex((l) => /^\s*❯\s+Search /.test(l)) : -1;
  if (search > 0) {
    const none = body.findIndex((l) => /^\s*Unavailable /.test(l));
    body.splice(none > 0 ? none : search);
  }

  // The status line of Copilot shows below its choices how it will look, with a box of its own.
  const sample = cli === "copilot" ? body.findIndex((l) => /^\s*Preview$/.test(l)) : -1;
  if (sample > 0) body.splice(sample);

  const marked = body.map((l, i) => (MARK.test(l) ? i : -1)).filter((i) => i >= 0);
  // /memory of Claude Code marks two. Enter belongs to the lower one, and the keys change above it.
  if (cli === "claude" && marked.length === 2 && list.keys.enter && !list.keys.space) {
    body[marked[0]] = body[marked[0]].replace("❯ ", "");
    marked.shift();
  }
  if ((!list.keys.enter && !list.keys.space) || marked.length !== 1) {
    // Only a page without any key but the one that closes it is there to be read.
    // Of keys that are cut off not all are known.
    list.kind = /\b(?:select|toggle|search|enter|edit|adjust|submit|confirm|navigate)\b|⏎|…$/i.test(keys) ? "other" : "read";
    list.keys = { enter: false, space: false, session: false, save: false, escSaves: false };
    if (goesOn || (marked.length === 0 && body.some((l) => /^\s*No sessions\b/.test(l)))) list.kind = "read";
    list.below = goesOn;
    list.above = body.some((l) => /\s{3}↑$/.test(l));
    list.about = text(body.map((l) => l.replace(/\s{3,}[↑↓]$/, ""))).replace(/^\n+/, "");
    return list;
  }
  const mark = MARK.exec(body[marked[0]])!;
  const column = mark[0].length;
  const isItem = (l: string) => l.length > column && l.slice(0, column).replace(/[❯›✔]/g, " ").trim() === "" && l[column] !== " ";
  let first = marked[0];
  let last = marked[0];
  // The list goes on while lines stand at the same place or further in.
  const within = (l: string) => l !== "" && l.replace("✔", " ").search(/\S/) >= column;
  // Groups of choices stand apart. What stands apart on one side only is no choice but a heading.
  const apart = (i: number) => body[i] === LINE || (cli === "claude" && body[i] === "");
  for (;;) {
    while (first > 0 && within(body[first - 1])) first--;
    if (!apart(first - 1)) break;
    let next = first - 1;
    while (next > 0 && within(body[next - 1])) next--;
    // omp draws a line below its first model and leaves a line free above it.
    if (next === first - 1 || !(apart(next - 1) || next === 0 || (right && body[next - 1] === ""))) break;
    first = next;
  }
  for (;;) {
    while (last + 1 < body.length && within(body[last + 1])) last++;
    if (!apart(last + 1) || !within(body[last + 2] ?? "") || !isItem(body[last + 2])) break;
    last += 2;
  }
  while (first < marked[0] && !isItem(body[first])) first++;
  // Copilot has groups with a heading: its arrows go on to the next group.
  const heading = (i: number) => cli === "copilot" && body[i] === "" && /^\p{L}/u.test(body[i + 1] ?? "") && !body[i + 2] && isItem(body[i + 3] ?? "") && within(body[i + 3]);
  const headings = new Set<number>();
  while (heading(last + 1)) {
    headings.add(last + 2);
    last += 4;
    while (last + 1 < body.length && within(body[last + 1])) last++;
  }
  // A long name leaves one space only before what is said about it, which begins at the same place in all.
  const notes = cli === "copilot" ? body.slice(first, last + 1).map((l) => /^.{2}\S+(?: \S+)*\s{2,}(?=\S)/.exec(l)?.[0].length ?? 0).filter(Boolean) : [];
  const noteAt = notes.length > 1 && new Set(notes).size === 1 ? notes[0] : 0;
  // Where each choice stands apart, the line below it belongs to it.
  const groups = body.slice(first, last + 1).join("\n").split("\n\n").map((g) => g.split("\n").length);
  const pairs = cli === "claude" && groups.length > 1 && groups.includes(2) && Math.max(...groups) === 2;
  const folders = cli === "omp" && /^Resume Session \(all/.test(list.title);
  let wasFolder = false;
  for (let i = first; i <= last; i++) {
    let line = body[i];
    if (!line || line === LINE || headings.has(i)) continue;
    if (noteAt > 0 && line[noteAt - 1] === " " && line[noteAt - 2] !== " " && line[noteAt]) line = `${line.slice(0, noteAt)} ${line.slice(noteAt)}`;
    // omp writes the folder of each conversation below it, at the same place, and its arrows pass over that.
    const folder: boolean = folders && i > first && i !== marked[0] && !wasFolder && /^(?:~|\/|[A-Za-z]:\\)/.test(line.slice(column));
    wasFolder = folder;
    if (!isItem(line) || folder || (pairs && i > first && body[i - 1] !== "")) {
      const item = list.items[list.items.length - 1];
      item.note = `${item.note} ${line.trim()}`.trim();
      continue;
    }
    // An answer of those before the start that goes on in the next line, at the same place.
    if (i > first && cli === "claude" && START_QUESTION.test(list.title) && /^\p{Ll}/u.test(line.slice(column))) {
      list.items[list.items.length - 1].label += ` ${line.trim()}`;
      continue;
    }
    if (i === marked[0]) list.current = list.items.length;
    const found = /^(?:\d+\. )?(?:\[(.)\] |([•✓]) )?(.*?)( ?[✔✓])?(?:\s{2,}(.*))?$/.exec(line.slice(column))!;
    // Copilot puts a tick before what is on and a dot before what is off, Claude Code writes the word.
    const word = list.keys.space && /^(?:on|off)$/.test(found[5] ?? "") ? found[5] : null;
    const tick = list.keys.space ? found[2] : undefined;
    list.items.push({
      label: ((!tick && found[2] ? `${found[2]} ` : "") + found[3]).replace(/ \(current\)$/, ""),
      note: word ? "" : (found[5] ?? ""),
      checked: word ? word === "on" : tick ? tick === "✓" : found[1] === undefined ? null : found[1] !== " " && found[1] !== "-",
      used: Boolean(/^\s*(?:❯ )?\s*✔ /.test(line) || found[4]) || / \(current\)$/.test(found[3]),
    });
  }
  if (list.current < 0) return { ...list, kind: "other", items: [] };
  // The marked model has arrows around how much it thinks, and one that does not think has a dash.
  if (models) for (const item of list.items) item.note = item.note.replace(/← (.+?) →/, "$1").replace(/\s*—\s*$/, "").trim();
  // Codex writes the time first.
  for (const item of list.items) {
    const time = /^(?:\d+\w+ ago|just now|now)$/.exec(item.label);
    if (time && item.note) [item.label, item.note] = [item.note, item.label];
  }
  list.above = /^\s*↑/.test(body[first - 1] ?? "") || bar.startsWith("│") || (middle > 0 && !right && list.items[0].label !== "✦ Roles");
  list.below = /^\s*↓/.test(body[last + 1] ?? "") || bar.endsWith("│") || (last === body.length - 1 && (middle > 0 ? !right : cli === "copilot" && /^\s?╰─/.test(lines[footer - 1])));
  list.above ||= beyond.above;
  list.below ||= beyond.below;
  if (place) {
    list.above = Number(place[1]) - 1 > list.current;
    list.below = Number(place[1]) + list.items.length - 1 - list.current < Number(place[2]);
  }
  list.about = [from.said, text(body.slice(0, first - (/^\s*↑/.test(body[first - 1] ?? "") ? 1 : 0))).trim()].filter(Boolean).join("\n");
  const after = body.slice(last + 1).map((l) => l.trim());
  list.adjust = after.map((l) => /^(?:\S )?(.+?)\s+←\/→ to adjust$/.exec(l)?.[1]).find(Boolean) ?? null;
  if (middle < 0) list.after = below(body.slice(last + 1));
  return list;
}

/** The folder a CLI asks about before it starts. A long path goes on in the next line. */
export function trustedFolder(list: CliList): string | null {
  const first = list.about.split(/\n\s*\n/)[0].split("\n").map((l) => l.replace(/^\s*(?:│ )?/, "").replace(/\s*│$/, "").trimEnd());
  return /^(?:\/|~|[A-Z]:\\)/.test(first[0]) ? first.join("") : null;
}

/** The same list, also when another choice is marked, a time went on or something was switched. */
export function sameList(a: CliList | null, b: CliList | null): boolean {
  if (!a || !b || a.kind !== b.kind || a.title !== b.title) return false;
  if (a.kind === "scale") return a.scale!.steps.join("\n") === b.scale!.steps.join("\n");
  return a.items.map((i) => i.label).join("\n") === b.items.map((i) => i.label).join("\n");
}

export type ListKey = "up" | "down" | "left" | "right" | "enter" | "space" | "session" | "clear" | "pageUp" | "pageDown";
export interface ListTerminal {
  read: () => CliList | null;
  press: (key: ListKey) => Promise<void>;
}
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Presses a key and waits until the terminal shows what it should do. */
async function step(terminal: ListTerminal, key: ListKey, done: (now: CliList) => boolean, wait: typeof pause): Promise<boolean> {
  await terminal.press(key);
  for (let i = 0; i < 40; i++) {
    await wait(50);
    const now = terminal.read();
    if (now && done(now)) return true;
  }
  return false;
}

const shown = (l: CliList) => `${l.current}\n${l.items.map((x) => x.label).join("\n")}`;

/**
 * Marks a choice, one step at a time. False if the terminal shows anything else on the way. A long list
 * can move under the mark, so what is marked has to be the next choice of the list as it was.
 */
export async function markItem(list: CliList, index: number, terminal: ListTerminal, wait = pause): Promise<boolean> {
  let now = terminal.read();
  if (!now || !sameList(list, now)) return false;
  for (let at = now.current; at !== index; ) {
    const next: number = at + (index > at ? 1 : -1);
    const before: CliList = now;
    const there = (l: CliList) =>
      l.kind === list.kind && l.title === list.title && (sameList(before, l) ? l.current === before.current + next - at : shown(l) !== shown(before)) && l.items[l.current]?.label === list.items[next].label;
    if (!(await step(terminal, index > at ? "down" : "up", there, wait))) return false;
    now = terminal.read();
    if (!now || !there(now)) return false;
    at = next;
  }
  return true;
}

/** What a press on a choice does: switch it, or take it. */
export const switches = (list: CliList, index: number): boolean =>
  list.keys.space && (list.items[index].checked !== null || (!list.keys.enter && list.items[index].note !== ""));

export async function takeItem(list: CliList, index: number, terminal: ListTerminal, wait = pause): Promise<boolean> {
  if (!(await markItem(list, index, terminal, wait))) return false;
  await terminal.press(switches(list, index) ? "space" : "enter");
  return true;
}

export async function setScale(list: CliList, index: number, terminal: ListTerminal, wait = pause): Promise<boolean> {
  let now = terminal.read();
  while (now && sameList(list, now) && now.scale!.current !== index) {
    const next: number = now.scale!.current + (index > now.scale!.current ? 1 : -1);
    if (!(await step(terminal, index > now.scale!.current ? "right" : "left", (l) => sameList(list, l) && l.scale!.current === next, wait))) return false;
    now = terminal.read();
  }
  return sameList(list, now);
}

/** As many choices as have a number key. */
export const PAGE = 9;

/** The first choice of the page that has the marked one. */
export const pageOf = (list: CliList): number =>
  list.items.length <= PAGE || list.current < PAGE ? 0 : Math.min(list.current - PAGE + 1, list.items.length - PAGE);

/**
 * Goes one page on or back from the one that starts at `start`. The terminal is moved only as far as
 * it lacks choices for a full page. `end`: there was nothing further. Null when it did not work.
 */
export async function turnPage(list: CliList, start: number, direction: "up" | "down", terminal: ListTerminal, wait = pause): Promise<{ list: CliList; start: number; end: boolean } | null> {
  const down = direction === "down";
  const count = list.items.length;
  const beyond = (l: CliList) => (down ? l.below : l.above);
  /** The choice next to this page, by its place in what the terminal shows. */
  const next = down ? Math.min(start + PAGE, count) : start - 1;
  const has = down ? count - next : next + 1;
  if (has >= PAGE || !beyond(list)) return has > 0 ? { list, start: down ? next : Math.max(0, start - PAGE), end: false } : null;

  const edge = down ? count - 1 : 0;
  if (!(await markItem(list, edge, terminal, wait))) return null;
  let now = terminal.read();
  if (!now) return null;
  let end = false;
  // Every step moves the mark by one, so the choice is as far from it as it was, and one more each time.
  const place = (l: CliList, steps: number) => l.current + (next - edge) + (down ? -steps : steps);
  let steps = 0;
  for (; ; ) {
    const at = place(now, steps);
    // One step further could take it out of sight.
    if ((down ? now.items.length - at >= PAGE || at <= 0 : at + 1 >= PAGE || at >= now.items.length - 1) || !beyond(now)) break;
    const before: CliList = now;
    if (!(await step(terminal, direction, (l) => l.title === list.title && shown(l) !== shown(before), wait))) {
      end = true;
      break;
    }
    now = terminal.read();
    if (!now || now.title !== list.title) return null;
    steps++;
  }
  const at = place(now, steps);
  // Nothing new came: this was the last page already.
  if (down ? at >= now.items.length : at < 0) return end || !beyond(now) ? { list: now, start: pageOf(now), end: true } : null;
  return { list: now, start: Math.max(0, down ? at : at - PAGE + 1), end };
}

/** Writes in the place of what stands there, and sends it once the terminal shows exactly that. */
export async function writeField(list: CliList, text: string, terminal: ListTerminal & { type: (text: string) => Promise<void> }, wait = pause): Promise<boolean> {
  const words = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (!words || !sameList(list, terminal.read())) return false;
  await terminal.press("clear");
  await wait(150);
  await terminal.type(words);
  const plain = (s: string) => s.normalize("NFC").replace(/\s+/g, "");
  for (let i = 0; i < 40; i++) {
    await wait(50);
    const now = terminal.read();
    if (!sameList(list, now) || plain(now!.field ?? "") !== plain(words)) continue;
    // Codex takes a key right after other text as part of a paste.
    await wait(300);
    await terminal.press("enter");
    return true;
  }
  return false;
}
