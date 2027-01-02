import { invoke } from "./backend";
import type { UiLanguage } from "./settings";
import { loadRecord, saveJson } from "./storage";
import { isTauriRuntime } from "./tauri";
import { boxText, screenLines, type ReplyCli } from "./terminalText";

export interface UsageLimit {
  minutes: number;
  used_percent: number;
  resets_at: number | null;
}

export interface CliUsage {
  cli: ReplyCli;
  /** Whose subscription it is, for a CLI that uses several. */
  provider?: string;
  limits: UsageLimit[];
  /** The plan has no limit, so there is no figure to show. */
  unlimited?: boolean;
  /** When the CLI reported it, in seconds since 1970. */
  at: number;
}

export async function readUsage(): Promise<CliUsage[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CliUsage[]>("read_usage");
}

/** From here on a limit is near. */
export const HIGH = 80;

const PLAN_KEY = "reynr.copilotPlan.v1";
const MONTH = 43_200;

/**
 * How much of the plan is used, as Copilot writes it at its box once its `quota` item is on. A plan
 * of a company often has no limit. Additional usage begins when all of the plan is used.
 */
export function copilotPlan(lines: string[]): number | "no limit" | null {
  // It stands in the line above the box, or below it in older versions. The edge of the box is a line too.
  const box = boxText(lines, "copilot");
  const above = box ? lines.slice(Math.max(0, box.row - 2), box.row) : [];
  const found = [...above, ...lines.filter((l) => l.trim()).slice(-4)]
    .map((l) => /(?:^|\s)Plan: (?:(?:[\d,.]+\/[\d,.]+ \()?(\d+(?:\.\d+)?)% used\b|(no limit|additional usage)\b)/.exec(l))
    .find(Boolean);
  if (!found) return null;
  return found[2] === "no limit" ? found[2] : found[2] ? 100 : Number(found[1]);
}

/** Copilot leaves its figure nowhere but on its screen. The last one is kept for when none is open. */
export function readCopilotUsage(sessionIds: string[], nowSeconds: number): CliUsage | null {
  const seen = sessionIds.map((id) => copilotPlan(screenLines(id))).find((p) => p !== null);
  if (seen !== undefined) saveJson(PLAN_KEY, { used: seen, at: nowSeconds });
  const { used, at } = loadRecord<number | string>(PLAN_KEY);
  if ((typeof used !== "number" && used !== "no limit") || typeof at !== "number") return null;
  // The plan starts over on the first of a month.
  const month = (s: number) => new Date(s * 1000).toISOString().slice(0, 7);
  if (month(at) !== month(nowSeconds)) return null;
  return used === "no limit" ? { cli: "copilot", limits: [], unlimited: true, at } : { cli: "copilot", limits: [{ minutes: MONTH, used_percent: used, resets_at: null }], at };
}

const ASKED_KEY = "reynr.copilotUsageShown.v1";
/** Whether Copilot was told to show it. It may still show none, such as with a model of the user's own. */
export const copilotUsageAsked = (): boolean => loadRecord<boolean>(ASKED_KEY).asked === true;
export async function showCopilotUsage(): Promise<void> {
  if (isTauriRuntime()) await invoke("show_copilot_usage");
  saveJson(ASKED_KEY, { asked: true });
}

const PROVIDERS: Record<string, string> = { anthropic: "Claude", "openai-codex": "Codex", "github-copilot": "Copilot" };
export const providerName = (provider: string): string => PROVIDERS[provider] ?? provider;

const SOURCE: Partial<Record<ReplyCli, string>> = { claude: "anthropic", codex: "openai-codex" };
/** How far apart two CLIs may give the end of the same window, in seconds. */
const SAME_END = 600;
const sameEnd = (a: UsageLimit, b: UsageLimit) => a.resets_at !== null && b.resets_at !== null && Math.abs(a.resets_at - b.resets_at) <= SAME_END;

/**
 * omp writes its figures down once an hour, so they fall behind those of Claude Code or Codex for the
 * same subscription. No account is named. It is the same one when their longest windows, which begin
 * with the first use of an account, end together. Then both show what was reported last.
 */
export function sameSubscription(list: CliUsage[]): CliUsage[] {
  const longest = (u: CliUsage) => u.limits.reduce<UsageLimit | null>((most, l) => (most && most.minutes >= l.minutes ? most : l), null);
  const isSame = (a: CliUsage, b: CliUsage) => {
    const [mine, other] = [longest(a), longest(b)];
    return mine !== null && other !== null && mine.minutes === other.minutes && sameEnd(mine, other);
  };
  return list.map((u) => {
    const twin = list.find((o) => (u.cli === "omp" ? SOURCE[o.cli] !== undefined && SOURCE[o.cli] === u.provider : o.cli === "omp" && SOURCE[u.cli] !== undefined && SOURCE[u.cli] === o.provider));
    if (!twin || !isSame(u, twin)) return u;
    let at = u.at;
    const limits = u.limits.map((l) => {
      const other = twin.limits.find((t) => t.minutes === l.minutes);
      // Within a window the figure only grows.
      const newer = other && (sameEnd(l, other) ? other.used_percent > l.used_percent : (other.resets_at ?? 0) > (l.resets_at ?? 0));
      if (newer) at = twin.at;
      return newer ? other : l;
    });
    // What omp has not seen since the window started over is missing there.
    for (const t of twin.limits) if (!limits.some((l) => l.minutes === t.minutes)) limits.push(t);
    return { ...u, limits: limits.sort((a, b) => a.minutes - b.minutes), at };
  });
}

/** Windows that have started over since the CLI reported them say nothing about now. */
export function currentUsage(list: CliUsage[], nowSeconds: number): CliUsage[] {
  return sameSubscription(list)
    .map((u) => ({
      ...u,
      limits: u.limits.filter((l) =>
        l.resets_at !== null ? l.resets_at > nowSeconds : u.at + l.minutes * 60 > nowSeconds
      ),
    }))
    .filter((u) => u.limits.length > 0 || u.unlimited);
}

export function windowName(lang: UiLanguage, minutes: number): string {
  const ko = lang === "ko";
  if (minutes === MONTH) return ko ? "월" : "mo";
  if (minutes % 10_080 === 0) return ko ? `${minutes / 10_080}주` : `${minutes / 10_080}w`;
  if (minutes % 1_440 === 0) return ko ? `${minutes / 1_440}일` : `${minutes / 1_440}d`;
  if (minutes % 60 === 0) return ko ? `${minutes / 60}시간` : `${minutes / 60}h`;
  return ko ? `${minutes}분` : `${minutes}m`;
}

export function untilReset(lang: UiLanguage, seconds: number): string {
  const ko = lang === "ko";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes >= 1_440) {
    const days = Math.floor(minutes / 1_440);
    const hours = Math.floor((minutes % 1_440) / 60);
    return ko ? `${days}일 ${hours}시간 뒤 초기화` : `resets in ${days}d ${hours}h`;
  }
  if (minutes >= 60) {
    return ko
      ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분 뒤 초기화`
      : `resets in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }
  return ko ? `${minutes}분 뒤 초기화` : `resets in ${minutes}m`;
}
