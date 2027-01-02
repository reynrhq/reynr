import { readQuestion } from "./cliQuestion";
import { offersOf, type ListAction, type TerminalHint } from "./listHints";
import { isCutOff, listIsOpen, popupText, type ReplyCli } from "./terminalText";

export interface ListItem {
  label: string;
  note: string;
  /** The one in use now. */
  used: boolean;
}

/** A list, a settings page or a page to read that a CLI opened after a command, in its own words. */
export interface CliList {
  /** A page to read can only be closed. Any other page is left to the terminal. */
  kind: "list" | "scale" | "read" | "other";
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
  /** All of a list that is longer than what the terminal shows, put together from its parts. */
  whole?: true;
  /** Steps that the left and right arrows go through, such as how much to think. */
  scale: { steps: string[]; current: number; /** Those already set, which Enter would take back. */ set?: boolean[] } | null;
  /** The one line that the arrows change where the steps are not all shown. */
  adjust: string | null;
  keys: { enter: boolean; session: boolean; save: boolean };
  /** What else it can do, such as showing the conversations of all projects. */
  actions: ListAction[];
  /** What it can do only in the terminal. */
  terminalOnly: TerminalHint[];
}
type Page = Omit<CliList, "actions" | "terminalOnly">;

/** A line drawn between groups of choices. */
const LINE = "\u0000";
// Claude Code writes in it when many arrow keys come at once: "scroll wheel is sending arrow keys".
const CLAUDE_EDGE = /^▔{10,}(?: [^▔]+ )?▔+$/;
const RULE = /^[\s─╌━▔▄▀╭╮╰╯├┤│┃╹╻┴┬]*$/;
const MARK = /^(\s*)([❯›])(\s+)(?:✔ )?(?=\S)/;
/** The line that Claude Code folds its older models behind. Enter on it shows them in the same list, or hides them. */
const FOLD = /^([▸▹▶▾▿▼])\s+(?=\S)/;
export const foldOf = (item: ListItem | undefined): "closed" | "open" | null => {
  const arrow = FOLD.exec(item?.label ?? "")?.[1];
  return !arrow ? null : arrow === "▸" ? "closed" : "open";
};
/** The list as it opens the next time, when its older models are folded again. */
export function folded(list: CliList): CliList {
  const at = list.items.findIndex((i) => foldOf(i) === "open");
  if (at < 0 || list.current >= at || list.items.findIndex((i) => i.used) > at) return list;
  return { ...list, items: [...list.items.slice(0, at), { ...list.items[at], label: list.items[at].label.replace("▾", "▸") }] };
}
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
export function startOf(lines: string[], footer: number, cli: ReplyCli): { start: number; title: string; said?: string } | null {
  if (cli === "claude") {
    const top = lastIndex(lines, footer, (l) => CLAUDE_EDGE.test(l.trim()));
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
  let said = lastIndex(lines, footer, (l) => /^[•■] |^\s+Worked for .+ • |^\s+permissions: |^\s*>_ OpenAI Codex\b/.test(l));
  // A long line goes on below.
  while (said >= 0 && said < footer && lines[said]) said++;
  return { start: said + 1, title: "" };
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
  if (cli === "agy") {
    const lines = screen.split("\n").map((l) => l.trimEnd());
    const page = agyPage(lines);
    // Its question about the folder names no key that closes it.
    return START_QUESTION.test(page.title) || (listIsOpen(screen) && !readQuestion(screen, cli)) ? { ...page, actions: [], terminalOnly: [], ...(page.kind !== "other" && agyHints(lines)) } : null;
  }
  const page = readPage(screen, cli);
  if (!page) return null;
  if (page.kind === "other" || START_QUESTION.test(page.title)) return { ...page, actions: [], terminalOnly: [] };
  const lines = pageLines(screen, cli);
  const footer = footerOf(lines);
  const offers = offersOf(cli, lines.slice(footer).map(bare), lines.slice(startOf(lines, footer - 1, cli)?.start ?? footer));
  return { ...page, ...offers };
}

/** What Antigravity names below its list and does only in the terminal. */
function agyHints(lines: string[]): Pick<CliList, "actions" | "terminalOnly"> {
  const from = lines.map((l) => l.startsWith("Keyboard: ")).lastIndexOf(true);
  if (from < 0) return { actions: [], terminalOnly: [] };
  const end = lines.findIndex((l, i) => i > from && !l);
  const keys = lines.slice(from, end < 0 ? undefined : end).flatMap((l) => l.replace(/^Keyboard: /, "").trim().split(/\s{2,}/)).filter((k) => !/^\S*[←↑→↓]/.test(k));
  const { actions, terminalOnly } = offersOf("agy", [keys.join(" · ")], []);
  const search = lines.some((l) => /^ {2}(?:Type to search conversations\.\.\.|Search:)/.test(l));
  return { actions, terminalOnly: search ? [...terminalOnly, { key: "", ko: "검색", en: "search" }] : terminalOnly };
}

/** Of Antigravity its models, its conversations and its question about the folder are read. Its other pages are left to the terminal. */
function agyPage(lines: string[]): Page {
  /** Below a list that is longer than its place. */
  const PART = /^ {2}\[(\d+)-(\d+) of (\d+) items\]$/;
  const page: Page = { kind: "other", title: "", about: "", items: [], current: -1, above: false, below: false, scale: null, adjust: null, keys: { enter: false, session: false, save: false } };
  const rowsFrom = (first: number) => {
    const end = lines.findIndex((l, i) => i >= first && (!/^[> ] \S/.test(l) || PART.test(l)));
    return lines.slice(first, end < 0 ? lines.length : end);
  };
  const known = (title: string, about: string, rows: string[], items: ListItem[], adjust: string | null = null): Page => {
    const current = rows.findIndex((l) => l.startsWith(">"));
    const one = rows.filter((l) => l.startsWith(">")).length === 1;
    const part = lines.map((l) => PART.exec(l)).filter(Boolean).pop();
    const more = { above: !!part && Number(part[1]) > 1, below: !!part && Number(part[2]) < Number(part[3]) };
    return one ? { ...page, kind: "list", title, about, items, current, adjust, ...more, keys: { ...page.keys, enter: true } } : page;
  };
  const trust = lines.indexOf("Do you trust the contents of this project?");
  if (trust >= 0) {
    const from = lines.lastIndexOf("Accessing workspace:", trust);
    const rows = rowsFrom(lines.findIndex((l, i) => i > trust && /^[> ] Yes, I trust this folder$/.test(l)));
    const about = lines.slice(from + 1, trust).map((l) => l.trim()).filter(Boolean).join("");
    return from >= 0 ? known("Trust this folder?", about, rows, rows.map((l) => ({ label: l.slice(2), note: "", used: false }))) : page;
  }
  const talks = lines.lastIndexOf("  Conversations");
  if (talks > 1 && /^ {3}CLI {4}Other {3}\(tab to cycle\)$/.test(lines[talks - 2]) && /^ {2}Type to search conversations\.\.\./.test(lines[talks + 1])) {
    const rows = rowsFrom(talks + 2);
    const parts = rows.map((l) => /^(\[CURRENT\] )?(.*?)\s{2,}(\d+ steps)\s{2,}(\S.*)$/.exec(l.slice(2)));
    // Searched for, it shows what was typed in place of the hint, so the whole list is meant here.
    if (parts.some((p) => !p)) return page;
    return known("Resume session", "", rows, parts.map((p) => ({ label: p![2], note: `${p![4]} · ${p![3]}`, used: p![1] !== undefined })));
  }
  const effort = lines.lastIndexOf("Set Effort");
  const line = lines.findIndex((l, i) => i > effort && /^\s+◂.*◉.*▸$/.test(l));
  if (effort > 0 && /^─{20,}$/.test(lines[effort - 1]) && line > 0) {
    const steps = [...lines[line + 1].matchAll(/\S+/g)];
    const from = steps.map((m) => Math.abs(m.index + (m[0].length - 1) / 2 - lines[line].indexOf("◉")));
    const about = (lines[line + 2] ?? "").replace(/\s+\(current\)$/, "").trim();
    return { ...page, kind: "scale", title: "Effort", about, scale: { steps: steps.map((m) => m[0]), current: from.indexOf(Math.min(...from)) }, keys: { ...page.keys, enter: true, save: true } };
  }
  const top = lines.lastIndexOf("Switch Model");
  const search = lines.findIndex((l, i) => i > top && /^ +─{10,}$/.test(l));
  if (top < 1 || !/^─{20,}$/.test(lines[top - 1]) || search < 0) return page;
  const rows = rowsFrom(search + 2);
  const items = rows.map((l) => {
    const [, label, now] = /^(.*?)(\s+\(current\b.*\))?$/.exec(l.slice(2))!;
    return { label, note: "", used: now !== undefined };
  });
  // How much the marked one thinks: the round mark stands over its name.
  const scale = lines.findIndex((l, i) => i > search && /^ {2}Effort\s+◂.*◉.*▸$/.test(l));
  const names = scale < 0 ? [] : [...lines[scale + 1].matchAll(/\S+/g)];
  const far = names.map((m) => Math.abs(m.index + (m[0].length - 1) / 2 - lines[scale].indexOf("◉")));
  const list = known("Select model", "", rows, items, names.length ? names[far.indexOf(Math.min(...far))][0] : null);
  // What that much thinking is good for.
  const about = scale < 0 ? "" : (lines.slice(scale + 2).find((l) => l) ?? "").trim();
  return list.kind === "list" && about && !about.startsWith("Keyboard: ") ? { ...list, after: about } : list;
}

function readPage(screen: string, cli: ReplyCli): Page | null {
  // The search in the commands of Codex, and the page with the whole conversation, are no lists.
  if (!listIsOpen(screen) || (cli === "codex" && /· full transcript ·/.test(screen.trimEnd().split("\n").slice(-2).join(" ")))) return null;
  if (readQuestion(screen, cli)) return null;
  if (cli === "copilot" && isCutOff(screen)) {
    return { kind: "other", title: "", about: "", items: [], current: -1, above: false, below: false, scale: null, adjust: null, keys: { enter: false, session: false, save: false } };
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
  // omp asks how much the model shall think in that role next. Not all of the levels fit on the line.
  const thinks = cli === "omp" ? /^│ (\S+ · \S+) → .*?\[ (?:\S )?(\S+) \]/.exec(lines[lines.length - 1]) : null;
  if (thinks) {
    return {
      kind: "list",
      title: thinks[1],
      about: "",
      items: [],
      current: -1,
      above: false,
      below: false,
      scale: null,
      adjust: thinks[2],
      keys: { enter: true, session: false, save: true },
    };
  }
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
      keys: { enter: true, session: false, save: true },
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
    keys: {
      enter: /(?:\benter(?:\/space)?|⏎)\s+(?:to\s+)?(?:select|save|confirm|apply|resume|open|continue|choose|view|default|models|assign)|⏎\/→ models/i.test(keys),
      session: /\bs (?:to use this session only|session)\b/.test(keys),
      save: /\benter (?:(?:to )?save|default)\b/.test(keys),
    },
  };
  // The place in the list goes on with the mark, and is no other list.
  const place = cli === "claude" ? / \((\d+) of (\d+)\)$/.exec(body[0]?.trim() ?? "") : null;
  if (!list.title && body.length) list.title = body.shift()!.trim().split(/\s{2,}/)[0].replace(/ \(\d+ of \d+\)$/, "");
  while (body.length && !body[0]) body.shift();
  // Some of its answers are out of view.
  if (cli === "copilot" && START_QUESTION.test(list.title) && /\bto scroll\b/.test(keys)) return { ...list, kind: "other" };

  /** What stands below the choices, such as what is set now or a warning. */
  const below = (rows: string[]) => {
    const said = rows.map((l) => (l === LINE ? "" : l.trim())).filter((l) => l && !/^─|^[↑↓]|←\/→ to adjust$|\bto (?:toggle|enable|disable)\b|^Unavailable\b|^(?:⌕|❯|>)/.test(l));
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
  // Copilot has a box to search in below its models. Those that can't be used come last.
  const search = cli === "copilot" && !models ? body.findIndex((l) => /^\s*❯\s+Search /.test(l)) : -1;
  if (search > 0) {
    const none = body.findIndex((l) => /^\s*Unavailable /.test(l));
    body.splice(none > 0 ? none : search);
  }

  // Codex has numbers for nine of its models only, and the names of the others stand one place further in.
  if (cli === "codex" && /^Select Model/.test(list.title) && body.some((l) => /^[ ›] \d\. \S/.test(l))) body.forEach((l, i) => (body[i] = l.replace(/^([ ›]) {5}(?=\S)/, "$1 0. ")));
  const marked = body.map((l, i) => (MARK.test(l) ? i : -1)).filter((i) => i >= 0);
  // On that line Enter saves nothing, so the keys below can say something else.
  if (cli === "claude" && list.title === "Select model" && marked.length === 1 && FOLD.test(body[marked[0]].replace(MARK, ""))) list.keys.enter = true;
  if (!list.keys.enter || marked.length !== 1) {
    // Only a page without any key but the one that closes it is there to be read.
    // Of keys that are cut off not all are known.
    list.kind = /\b(?:select|toggle|search|enter|edit|adjust|submit|confirm|navigate)\b|⏎|…$/i.test(keys) ? "other" : "read";
    list.keys = { enter: false, session: false, save: false };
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
    const found = /^(?:\d+\. +)?(?:\[(.)\] |([•✓]) )?(.*?)( ?[✔✓])?(?:\s{2,}(.*))?$/.exec(line.slice(column))!;
    const fold = cli === "claude" ? FOLD.exec(line.slice(column)) : null;
    if (fold) {
      list.items.push({ label: `${"▸▹▶".includes(fold[1]) ? "▸" : "▾"} ${line.slice(column + fold[0].length).trim()}`, note: "", used: false });
      continue;
    }
    list.items.push({
      label: ((found[2] ? `${found[2]} ` : "") + found[3]).replace(/ \(current\)$/, ""),
      note: found[5] ?? "",
      used: Boolean(/^\s*(?:❯ )?\s*✔ /.test(line) || found[4]) || / \(current\)$/.test(found[3]),
    });
  }
  if (list.current < 0) return { ...list, kind: "other", items: [] };
  // The marked model has arrows around how much it thinks, and one that does not think has a dash.
  const chosen = models ? /← (.+?) →/.exec(list.items[list.current].note)?.[1] ?? null : null;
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
  list.adjust = after.map((l) => /^(?:\S )?(.+?)\s+←\/→ to adjust$/.exec(l)?.[1]).find(Boolean) ?? chosen;
  if (middle < 0) list.after = below(body.slice(last + 1));
  // Below its models omp says what the marked one is used for.
  else if (list.title === "Models" && list.items[0]?.label !== "✦ Roles" && list.items[list.current] && lines.slice(from.start, footer).some((l) => /│\s+● default\b/.test(l))) list.items[list.current].used = true;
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

export type ListKey = "up" | "down" | "left" | "right" | "enter" | "session" | "pageUp" | "pageDown";
export interface ListTerminal {
  read: () => CliList | null;
  press: (key: ListKey, times?: number) => Promise<void>;
  /** It takes several steps that are sent at once, which is a lot faster than waiting for each of them. */
  strides?: boolean;
}
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Presses a key and waits until the terminal shows what it should do. */
async function step(terminal: ListTerminal, key: ListKey, done: (now: CliList) => boolean, wait: typeof pause): Promise<boolean> {
  await terminal.press(key);
  for (let i = 0; i < 100; i++) {
    await wait(20);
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
  if (terminal.strides && Math.abs(index - now.current) > 1 && onlyOnce(list, index)) {
    await terminal.press(index > now.current ? "down" : "up", Math.abs(index - now.current));
    for (let i = 0; i < 100; i++) {
      await wait(20);
      now = terminal.read();
      if (now && now.kind === list.kind && now.title === list.title && now.items[now.current]?.label === list.items[index].label) return true;
    }
    return false;
  }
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

const onlyOnce = (list: CliList, index: number) => list.items.filter((i) => i.label === list.items[index].label).length === 1;

/**
 * Goes several choices on from the marked one. `moved`: how far the list went under the mark, told by a
 * choice that is in view before and after. `end`: the mark did not go that far. Null when it can't be told.
 */
async function stride(list: CliList, count: number, down: boolean, terminal: ListTerminal, wait: typeof pause): Promise<{ list: CliList; moved: number; end: boolean } | null> {
  // Nothing is pressed once the list was closed, as the keys would go to the message box of the CLI.
  if (terminal.read()?.title !== list.title) return null;
  // After the last one Copilot can have models that can't be used, so it goes no further than what is seen.
  count = Math.max(1, Math.min(count, down ? list.items.length - 1 - list.current : list.current));
  await terminal.press(down ? "down" : "up", count);
  let last = "";
  for (let i = 0, still = 0; i < 100; i++) {
    await wait(20);
    const now = terminal.read();
    if (now?.kind === "other" && count === 1) {
      await terminal.press(down ? "up" : "down");
      for (let n = 0; n < 50; n++) {
        await wait(20);
        const back = terminal.read();
        if (back && back.title === list.title && back.items[back.current]?.label === list.items[list.current].label) return { list: back, moved: 0, end: true };
      }
      return null;
    }
    if (!now || now.title !== list.title) continue;
    // Read while it is being drawn, a list can have one choice twice and lack another. So it is taken once it stays.
    const drawn = shown(now) === last && new Set(now.items.map((i) => i.label)).size === now.items.length;
    const same = now.items.findIndex((x) => list.items.some((y) => y.label === x.label));
    // In a very small window nothing is in view before and after. One step moves the mark by one.
    const moved = same < 0 ? (count === 1 && now.items.length > 0 ? list.current + (down ? 1 : -1) - now.current : null) : list.items.findIndex((y) => y.label === now.items[same].label) - same;
    if (drawn && moved !== null && now.current + moved - list.current === (down ? count : -count)) return { list: now, moved, end: false };
    still = drawn ? still + 1 : 0;
    last = shown(now);
    // Where nothing is left to go to nothing answers.
    // Only Copilot does not say that there is more. The others are waited for, as a busy computer is slow to answer.
    if (still >= 15 && (terminal.strides || !(down ? now.below : now.above))) return moved !== null ? { list: now, moved, end: true } : null;
  }
  return null;
}

export async function takeItem(list: CliList, index: number, terminal: ListTerminal, wait = pause): Promise<boolean> {
  if (!(await markItem(list, index, terminal, wait))) return false;
  await terminal.press("enter");
  return true;
}

/** Shows or hides what is folded. The mark goes back to the model in use when that can be seen. */
export async function toggleFold(terminal: ListTerminal, wait = pause): Promise<boolean> {
  const before = terminal.read();
  const was = foldOf(before?.items[before.current]);
  if (!was) return false;
  await terminal.press("enter");
  for (let i = 0, last = ""; i < 100; i++) {
    await wait(20);
    const now = terminal.read();
    const is = foldOf(now?.items[now.current]);
    // Taken once it stays, as it can be read while it is being drawn.
    if (now && is && is !== was && shown(now) === last) {
      const used = now.items.findIndex((x) => x.used);
      return used < 0 || markItem(now, used, terminal, wait);
    }
    last = now ? shown(now) : "";
  }
  return false;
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

/** How much a model can think, from little to much. Only for telling the direction and the name. */
const LEVELS = ["inherit", "off", "none", "auto", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
/** How much the marked model thinks now. Null when it says something else there, such as how Fusion routes. */
export function levelOf(list: CliList | null): string | null {
  const word = /^(extra high|\S+)(?: effort\b.*)?$/i.exec(list?.adjust ?? "")?.[1].toLowerCase().replace("extra ", "x") ?? "";
  return LEVELS.includes(word) ? word : null;
}

/** How often the screen is looked at after a key for a level. */
const LEVEL_LOOKS = 20;
/** Goes one level on and tells which one it is then. Null where the key changes nothing. `pace`: the most looks an answer took so far. */
async function nextLevel(direction: "left" | "right", terminal: ListTerminal, wait: typeof pause, pace = { looks: 0 }): Promise<string | null> {
  const before = levelOf(terminal.read());
  if (before === null) return null;
  await terminal.press(direction);
  // At an end nothing answers. How long the others took tells how long to wait for that.
  const most = pace.looks === 0 ? LEVEL_LOOKS : Math.min(LEVEL_LOOKS, Math.max(8, pace.looks * 4));
  for (let i = 1; i <= most; i++) {
    await wait(20);
    const now = levelOf(terminal.read());
    if (now === null || now === before) continue;
    pace.looks = Math.max(pace.looks, i);
    return now;
  }
  return null;
}

/** False when the terminal does not get there. */
export async function setLevel(level: string, terminal: ListTerminal, wait = pause): Promise<boolean> {
  for (let i = 0; i < LEVELS.length; i++) {
    const now = levelOf(terminal.read());
    if (now === null) return false;
    if (now === level) return true;
    if (!(await nextLevel(LEVELS.indexOf(level) > LEVELS.indexOf(now) ? "right" : "left", terminal, wait))) return false;
  }
  return levelOf(terminal.read()) === level;
}

/**
 * The levels the marked model has. A CLI shows only the one that is set, so this goes to both ends and
 * back, which changes nothing until the list is saved. omp goes on from the last one to the first. Null
 * when it was stopped on the way.
 */
export async function findLevels(terminal: ListTerminal, stopped: () => boolean, wait = pause): Promise<string[] | null> {
  const from = levelOf(terminal.read());
  if (from === null) return null;
  const found = new Set([from]);
  let round = false;
  const pace = { looks: 0 };
  for (const direction of ["right", "left"] as const) {
    while (!round && !stopped()) {
      const now = await nextLevel(direction, terminal, wait, pace);
      if (now === null) break;
      // On the way back from the end the ones in between were seen before.
      round = direction === "right" && found.has(now);
      found.add(now);
    }
  }
  const back = await setLevel(from, terminal, wait);
  return back && !stopped() ? LEVELS.filter((l) => found.has(l)) : null;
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
  let strode: number | null = null;
  if (terminal.strides) {
    for (strode = place(now, 0); !end && beyond(now); ) {
      const lacks: number = PAGE - (down ? now.items.length - strode : strode + 1);
      const most = Math.min(lacks, Math.max(1, Math.floor(now.items.length / 2)), down ? strode : now.items.length - 1 - strode);
      if (most < 1) break;
      let gone: Awaited<ReturnType<typeof stride>> = await stride(now, most, down, terminal, wait);
      if (!gone) return null;
      strode -= gone.moved;
      now = gone.list;
      end = gone.end;
      // Near its ends the list can move further than the mark, so that the next choice is out of sight.
      while (down ? strode < 0 : strode >= now.items.length) {
        gone = await stride(now, 1, !down, terminal, wait);
        if (!gone || gone.end) return null;
        strode -= gone.moved;
        now = gone.list;
        if (down ? strode >= 0 : strode < now.items.length) return { list: now, start: Math.max(0, down ? strode : strode - PAGE + 1), end: false };
      }
    }
  } else for (; ; ) {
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
  const at = strode ?? place(now, steps);
  // Nothing new came: this was the last page already.
  if (down ? at >= now.items.length : at < 0) return end || !beyond(now) ? { list: now, start: pageOf(now), end: true } : null;
  return { list: now, start: Math.max(0, down ? at : at - PAGE + 1), end };
}

/**
 * Goes to both ends of a list and puts it together, so that all of it can be shown at once. Ends on the
 * choice in use, or where it was. Null when it did not get there.
 */
export async function readWhole(terminal: ListTerminal, stopped: () => boolean, wait = pause): Promise<CliList | null> {
  const title = terminal.read()?.title;
  // On a busy computer a list can stay half drawn for a moment. What does not fit together then is read again.
  for (let tries = 0; tries < 3; tries++) {
    const whole = await readOnce(terminal, stopped, wait);
    if (whole || stopped()) return whole;
    await wait(150);
    if (terminal.read()?.title !== title) return null;
  }
  return null;
}

async function readOnce(terminal: ListTerminal, stopped: () => boolean, wait: typeof pause): Promise<CliList | null> {
  let first = terminal.read();
  for (let i = 0, before = ""; i < 20 && first && shown(first) !== before; i++) {
    before = shown(first);
    await wait(20);
    first = terminal.read();
  }
  if (!first || first.items.length === 0) return null;
  let now = first;
  /** Where the first choice in view stands, counted from the one that was first at the start. */
  let from = 0;
  const all = new Map(now.items.map((item, i) => [i, item]));
  for (const down of [true, false]) {
    const last = (l: CliList) => l.current === (down ? l.items.length - 1 : 0);
    for (let end = false, i = 0; !end && !(last(now) && !(down ? now.below : now.above)) && i < 200; i++) {
      if (stopped()) return null;
      const gone = await stride(now, Math.max(1, Math.floor(now.items.length / 2)), down, terminal, wait);
      if (!gone) return null;
      now = gone.list;
      from += gone.moved;
      end = gone.end;
      now.items.forEach((item, n) => all.set(from + n, item));
    }
  }
  const places = [...all.keys()].sort((a, b) => a - b);
  const items = places.map((n) => all.get(n)!);
  // Two of the same name could not be told apart, and none may be missing in between.
  if (new Set(items.map((i) => i.label)).size !== items.length || places.at(-1)! - places[0] !== items.length - 1) return null;
  const used = items.findIndex((i) => i.used);
  const whole: CliList = { ...now, items, current: from + now.current - places[0], above: false, below: false, whole: true };
  const back = used >= 0 ? used : first.current - places[0];
  return (await markInWhole(whole, back, terminal, wait)) ? { ...whole, current: back, adjust: terminal.read()?.adjust ?? null } : null;
}

/** Whether what the terminal shows is a part of the whole list, in the same order. A model that was chosen moves to its start. */
export function isPartOf(list: CliList, whole: CliList): boolean {
  const from = whole.items.findIndex((i) => i.label === list.items[0]?.label);
  return from >= 0 && list.items.every((i, n) => whole.items[from + n]?.label === i.label);
}

/** Marks a choice of a whole list, also one that the terminal does not show now. False if it does not get there. */
export async function markInWhole(whole: CliList, index: number, terminal: ListTerminal, wait = pause): Promise<boolean> {
  const label = (l: CliList | null) => (l && l.title === whole.title ? l.items[l.current]?.label : undefined);
  const at = whole.items.findIndex((i) => i.label === label(terminal.read()));
  if (at < 0 || !whole.items[index]) return false;
  if (at === index) return true;
  await terminal.press(index > at ? "down" : "up", Math.abs(index - at));
  for (let i = 0; i < 100; i++) {
    await wait(20);
    if (label(terminal.read()) === whole.items[index].label) return true;
  }
  return false;
}

/**
 * The page as it is once its first or last choice was marked. Copilot moves its list with the mark, so
 * other choices can be in view than when the page was turned.
 */
export function pageAfterMark(turned: { list: CliList; start: number; end: boolean }, mark: number, now: CliList | null, direction: "up" | "down"): { list: CliList; start: number; mark: number } {
  const at = now?.items.findIndex((i) => i.label === turned.list.items[mark]?.label) ?? -1;
  if (!now || at < 0 || sameList(turned.list, now)) return { list: turned.list, start: turned.start, mark };
  const first = direction === "down" ? at : Math.max(0, at - PAGE + 1);
  // Nothing comes after the last page, so it is filled up with what stands before it.
  return { list: now, start: turned.end && direction === "down" ? Math.min(first, Math.max(0, now.items.length - PAGE)) : first, mark: at };
}
