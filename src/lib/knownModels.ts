import { foldOf, folded, type CliList } from "./cliList";

/**
 * The models each CLI listed last and the levels each of them has, as the CLI showed them. The menu
 * shows them at once while the CLI opens its list again, which then takes their place.
 */
const KEY = "reynr.knownModels.v1";
export interface KnownList {
  list: CliList;
  start: number;
}
interface Known {
  lists: Record<string, KnownList>;
  levels: Record<string, string[]>;
}

function load(): Known {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    const lists = Object.entries((saved?.lists ?? {}) as Record<string, KnownList>).filter(
      ([, k]) => Number.isInteger(k?.start) && Array.isArray(k?.list?.items) && k.list.items.every((i) => typeof i?.label === "string" && typeof i.note === "string") && typeof k.list.keys === "object" && k.list.keys !== null
    );
    const levels = Object.entries((saved?.levels ?? {}) as Record<string, string[]>).filter(([, l]) => Array.isArray(l) && l.every((x) => typeof x === "string"));
    return { lists: Object.fromEntries(lists), levels: Object.fromEntries(levels) };
  } catch {
    return { lists: {}, levels: {} };
  }
}

let known: Known | null = null;
const all = () => (known ??= load());
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(all()));
  } catch {
    // Without it the menu waits for the CLI again.
  }
};

export const knownList = (cli: string): KnownList | undefined => all().lists[cli];
export function keepList(cli: string, list: CliList, start: number): void {
  list = folded(list);
  // What stands around the models can be about the account.
  const next = { list: { ...list, about: "", after: undefined, actions: [], terminalOnly: [] }, start };
  if (JSON.stringify(all().lists[cli]) === JSON.stringify(next)) return;
  all().lists[cli] = next;
  save();
}

/** What each task says it uses, as below its message box, and the choice that was in use when its models were last listed. */
const shownIn = new Map<string, string>();
const usedIn = new Map<string, string>();
export const noteShown = (sessionId: string, model: string | null): void => void (model && shownIn.set(sessionId, model));
export const noteUsed = (sessionId: string, list: CliList): void => {
  const used = list.items.find((i) => i.used);
  if (used) usedIn.set(sessionId, used.label);
};

const plain = (s: string) => s.toLowerCase().replace(/\(default\)/g, "").replace(/[^\p{L}\d]/gu, "");
/**
 * The remembered models as they are for one task. Another task may have used another one last, and a
 * mark that moves a second later looks like a list that changes. Where two choices are the same model
 * and it is not known which was taken, neither is marked (`used` is -1).
 */
export function knownFor(known: KnownList, sessionId: string, page: number): KnownList {
  const { list } = known;
  const shown = shownIn.get(sessionId);
  const level = shown && / (?:· )?(none|minimal|low|medium|high|extra high|xhigh|max|ultra)$/i.exec(shown);
  const name = shown && plain(level ? shown.slice(0, level.index) : shown);
  const fits = list.items.flatMap((i, n) => (name && (plain(i.label) === name || plain(i.note).includes(name)) ? [n] : []));
  const own = list.items.findIndex((i) => i.label === usedIn.get(sessionId));
  const before = list.items.findIndex((i) => i.used);
  const used = fits.length === 0 ? (own >= 0 ? own : name && list.items.some((i) => foldOf(i) === "closed") ? -1 : before) : (fits.includes(own) ? own : fits.includes(before) ? before : fits.length === 1 ? fits[0] : -1);
  const adjust = level && list.adjust !== null ? level[1].toLowerCase() : used === before ? list.adjust : null;
  if (used === before && adjust === list.adjust) return known;
  const start = list.whole || used < 0 || (used >= known.start && used < known.start + page) ? known.start : used - (used % page);
  return { list: { ...list, adjust, current: used < 0 ? list.current : used, items: list.items.map((i, n) => ({ ...i, used: n === used })) }, start };
}

export const knownLevels = (model: string): string[] | undefined => all().levels[model];
export function keepLevels(model: string, levels: string[]): void {
  if (JSON.stringify(all().levels[model]) === JSON.stringify(levels)) return;
  all().levels[model] = levels;
  save();
}

/** Only for tests: as after a start of the app. */
export const forgetLoaded = () => void (known = null);
