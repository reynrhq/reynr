import { invoke } from "./backend";
import type { UiLanguage } from "./settings";
import { isTauriRuntime } from "./tauri";
import type { ReplyCli } from "./terminalText";

/** What was done in Reynr within one hour, by the tasks of one CLI. */
export interface ActiveHour {
  /** The begin of the hour, in ms. */
  at: number;
  cli: ReplyCli;
  turns: number;
  /** As the CLI works it out. Codex gives none. */
  usd: number;
}

export interface WorkDone {
  /** When counting began, in ms. 0: nothing was counted yet. */
  since: number;
  hours: ActiveHour[];
}

export async function readActivity(): Promise<WorkDone> {
  return isTauriRuntime() ? invoke<WorkDone>("read_activity") : { since: 0, hours: [] };
}

/** How full a conversation is, in percent, and what it has cost so far. Null: the CLI does not say. */
export interface Meter {
  percent: number | null;
  usd: number | null;
}

export async function readMeter(task: string, command: ReplyCli, cwd: string, conversation: string | null): Promise<Meter> {
  return isTauriRuntime() ? invoke<Meter>("conversation_meter", { task, command, cwd, conversation }) : { percent: null, usd: null };
}

/** omp draws it in the edge of its box: `▶─41.3%────╎──┃──200K─`. */
export function ompPercent(lines: string[]): number | null {
  const found = lines.slice(-8).map((l) => /[▶─](\d{1,3}(?:\.\d+)?)%─.*─\d+(?:\.\d+)?[KM]─/.exec(l)).filter(Boolean).pop();
  return found ? Math.min(100, Number(found[1])) : null;
}

export function money(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The first moment of a day of the user's own time. */
const dayOf = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);
/** By the calendar: a day is not always 24 hours long. */
const daysFrom = (day: number, days: number): number => {
  const d = new Date(day);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

/** The last 30 days, today included, of all CLIs together. */
export function lastMonth(work: WorkDone, now: number) {
  const from = daysFrom(dayOf(now), -29);
  const hours = work.hours.filter((h) => h.at >= from && h.at <= now);
  const sum = (key: "turns" | "usd") => hours.reduce((n, h) => n + h[key], 0);
  // Those that were at work but gave no amount, so that nobody takes the sum for all of it.
  const worked = [...new Set(hours.filter((h) => h.turns > 0).map((h) => h.cli))];
  const silent = worked.filter((cli) => !hours.some((h) => h.cli === cli && h.usd > 0));
  return { turns: sum("turns"), usd: sum("usd"), silent };
}

export interface ActiveDay {
  day: number;
  turns: number;
  usd: number;
  /** 0 for none, up to 4 for the busiest. */
  level: number;
}

const WEEKS = 53;
/** The last year in weeks that begin on Monday. Days that are still to come are left out. */
export function yearOf(work: WorkDone, now: number): { weeks: ActiveDay[][]; months: { week: number; month: number }[] } {
  const today = dayOf(now);
  const byDay = new Map<number, { turns: number; usd: number }>();
  for (const h of work.hours) {
    const sum = byDay.get(dayOf(h.at)) ?? { turns: 0, usd: 0 };
    byDay.set(dayOf(h.at), { turns: sum.turns + h.turns, usd: sum.usd + h.usd });
  }
  const weekday = (new Date(today).getDay() + 6) % 7;
  const first = daysFrom(today, -weekday - (WEEKS - 1) * 7);
  const most = Math.max(1, ...[...byDay].filter(([day]) => day >= first).map(([, d]) => d.turns));
  const weeks: ActiveDay[][] = [];
  const months: { week: number; month: number }[] = [];
  for (let week = 0; week < WEEKS; week++) {
    const days = Array.from({ length: 7 }, (_, i) => daysFrom(first, week * 7 + i)).filter((day) => day <= today);
    weeks.push(
      days.map((day) => {
        const { turns, usd } = byDay.get(day) ?? { turns: 0, usd: 0 };
        return { day, turns, usd, level: turns === 0 ? 0 : Math.ceil((turns / most) * 4) };
      })
    );
    const begins = days.find((day) => new Date(day).getDate() === 1);
    // Too near to the edge its name would not fit.
    if (begins !== undefined && week < WEEKS - 2) months.push({ week, month: new Date(begins).getMonth() });
  }
  return { weeks, months };
}

export const monthName = (lang: UiLanguage, month: number): string =>
  lang === "ko" ? `${month + 1}월` : new Date(2026, month, 1).toLocaleDateString("en-US", { month: "short" });
export const dayName = (lang: UiLanguage, day: number): string =>
  new Date(day).toLocaleDateString(lang === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "long", day: "numeric" });
