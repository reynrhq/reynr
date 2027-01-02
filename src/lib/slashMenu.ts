import { boxText, type ReplyCli } from "./terminalText";

export interface SlashItem {
  /** Without the slash. */
  name: string;
  about: string;
  /** Claude Code cuts the start of a long name in a narrow terminal, so it cannot be filled in. */
  cut?: boolean;
}

export interface SlashMenu {
  items: SlashItem[];
  /** How many the CLI has below the ones it shows. Null when it does not say. */
  more: number | null;
}

/** omp leaves out the slash and puts a symbol first; the others write "/name  what it does". */
const ROW: Record<ReplyCli, RegExp> = {
  claude: /^\s{2,4}(?:❯\s*)?(?:\/|(?=…))(…?[\w:.-]+)(?: \([^)]*\))?\s*?(?:\s{2,}(.*))?$/,
  codex: /^\s{0,4}(?:›\s*)?\/([\w:.-]+)\s{2,}(.*)$/,
  copilot: /^\s{0,4}┃?\s*(?:❯\s*)?\/([\w:.-]+)(?:\s{2,}(.*))?$/,
  omp: /^\s{0,4}(?:❯\s+)?[^\s\w]\S*\s+([a-z][\w:.-]*)(?:\s{2,}(.*))?$/,
  agy: /^(?:> | {2})\/([\w:.-]+)(?: \([^)]*\))?(?:\s{2,}(.*))?$/,
};
const MORE = /↓\s+(\d+) more/;
const MORE_ROW = /^\s*[↑↓]\s+\d+ more/;
/** The end of a long description, under itself. */
const GOES_ON = /^\s{8,}\S/;

/**
 * The commands a CLI lists after a slash, as they are on its screen, or null when its box does not
 * hold `typed` or nothing is listed. Codex and Copilot list them above the box, omp and Antigravity below it.
 * Claude Code does either: above when it has the whole screen, below otherwise.
 */
export function readSlashMenu(lines: string[], cli: ReplyCli, typed: string): SlashMenu | null {
  const box = boxText(lines, cli);
  if (!box || !box.text.startsWith(typed)) return null;
  // Past the frame of the box.
  const below = () => readRows(lines.slice(box.row + (cli === "claude" || cli === "agy" ? 2 : 1)), cli, true);
  const above = () => {
    let end = box.row - 1;
    // Once its list was longer, Copilot keeps that room free between the list and the box.
    if (cli === "copilot") while (end > 0 && !lines[end - 1].trim()) end -= 1;
    let y = end;
    while (y > 0 && (ROW[cli].test(lines[y - 1]) || GOES_ON.test(lines[y - 1]) || MORE_ROW.test(lines[y - 1]))) y -= 1;
    return readRows(lines.slice(y, end), cli, false);
  };
  if (cli === "claude") return below() ?? above();
  // A command in full: Copilot shows only what can follow it, such as "/model plan". Enter runs it alone too.
  if (cli === "copilot" && typed.length > 1 && lines.slice(0, box.row).some((l) => l.replace(/^\s{0,4}┃?\s*(?:❯\s*)?/, "").startsWith(`${typed} `)))
    return above() ?? { items: [{ name: typed.slice(1), about: "" }], more: null };
  return cli === "omp" || cli === "agy" ? below() : above();
}

/**
 * The command that Enter runs now, or null when that is not certain: with arguments what is written,
 * else the one marked in the list, which can be another than the letters say.
 */
export function commandAtEnter(lines: string[], cli: ReplyCli): string | null {
  const box = boxText(lines, cli);
  // Behind it the CLI may show in grey what can follow, such as "[plan|auto|<model-id>]".
  const written = box?.text.replace(/\s+[[<].*$/, "") ?? "";
  const text = /^\/[\w:.-]+(?:\s.*)?$/.test(written) ? written : null;
  if (!box || !text || /\s/.test(text)) return text;
  // Copilot lists forms with arguments too ("/model plan"), all in the frame of its box.
  const framed = cli === "copilot" && lines.map((l) => /^┃\s*❯\s*\/([\w:.-]+)/.exec(l)?.[1]).find((name) => name);
  if (framed) return `/${framed}`;
  const menu = readSlashMenu(lines, cli, text);
  if (!menu) return text;
  const names = new Set(menu.items.filter((i) => !i.cut).map((i) => i.name));
  const marked = lines
    .filter((l, y) => y !== box.row && (cli === "agy" ? /^> \// : /^\s*┃?\s*[❯›]\s/).test(l))
    .map((l) => ROW[cli].exec(l.replace(/\s*[│█]+\s*$/, ""))?.[1])
    .filter((name) => name !== undefined && names.has(name))
    .pop();
  return marked ? `/${marked}` : null;
}

function readRows(lines: string[], cli: ReplyCli, below: boolean): SlashMenu | null {
  const items: SlashItem[] = [];
  let more: number | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\s*[│█]+\s*$/, "");
    const row = ROW[cli].exec(line);
    const last = items[items.length - 1];
    if (row) items.push({ name: row[1], about: (row[2] ?? "").trim(), ...(row[1].startsWith("…") && { cut: true }) });
    else if (last && GOES_ON.test(line)) last.about += ` ${line.trim()}`;
    else if (!last && MORE_ROW.test(line)) continue;
    // Above the list, the end of what the agent wrote.
    else if (!last && !below) continue;
    else {
      more = Number(MORE.exec(line)?.[1] ?? NaN);
      if (Number.isNaN(more)) more = null;
      break;
    }
  }
  return items.length > 0 ? { items, more } : null;
}

/** Those a search finds, with the ones that start with it first. */
export function matching(items: SlashItem[], query: string): SlashItem[] {
  const wanted = query.replace(/^\//, "").toLowerCase();
  const at = (i: SlashItem) => i.name.toLowerCase().indexOf(wanted);
  const starts = (i: SlashItem) => at(i) === 0 || i.name.toLowerCase().split(":").some((part) => part.startsWith(wanted));
  return [...items.filter(starts), ...items.filter((i) => !starts(i) && at(i) >= 0)];
}

/** Adds what came into view below. Null when nothing new did. */
export function addBelow(known: SlashMenu, seen: SlashMenu): SlashMenu | null {
  const at = seen.items.findIndex((i) => i.name === known.items[known.items.length - 1].name);
  if (at < 0) return null;
  const names = new Set(known.items.map((i) => i.name));
  const added = seen.items.slice(at + 1).filter((i) => !names.has(i.name));
  return added.length > 0 ? { items: [...known.items, ...added], more: seen.more } : null;
}
