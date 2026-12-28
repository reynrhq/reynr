import { invoke } from "./backend";
import type { UiLanguage } from "./settings";
import { loadRecord, saveJson } from "./storage";
import { isTauriRuntime } from "./tauri";
import { screenLines, type ReplyCli } from "./terminalText";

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
  /** When the CLI reported it, in seconds since 1970. */
  at: number;
}

export async function readUsage(): Promise<CliUsage[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CliUsage[]>("read_usage");
}

const PLAN_KEY = "reynr.copilotPlan.v1";
const MONTH = 43_200;

/** How much of the plan is used, as Copilot writes it below its box once its `quota` item is on. */
export function copilotPlan(lines: string[]): number | null {
  const found = lines
    .filter((l) => l.trim())
    .slice(-4)
    .map((l) => /(?:^|\s)Plan: (?:[\d,.]+\/[\d,.]+ \()?(\d+(?:\.\d+)?)% used\b/.exec(l)?.[1])
    .find(Boolean);
  return found === undefined ? null : Number(found);
}

/** Copilot leaves its figure nowhere but on its screen. The last one is kept for when none is open. */
export function readCopilotUsage(sessionIds: string[], nowSeconds: number): CliUsage | null {
  const seen = sessionIds.map((id) => copilotPlan(screenLines(id))).find((p) => p !== null);
  if (seen !== undefined) saveJson(PLAN_KEY, { used: seen, at: nowSeconds });
  const { used, at } = loadRecord<number>(PLAN_KEY);
  if (typeof used !== "number" || typeof at !== "number") return null;
  // The plan starts over on the first of a month.
  const month = (s: number) => new Date(s * 1000).toISOString().slice(0, 7);
  return month(at) === month(nowSeconds) ? { cli: "copilot", limits: [{ minutes: MONTH, used_percent: used, resets_at: null }], at } : null;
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

/** Windows that have started over since the CLI reported them say nothing about now. */
export function currentUsage(list: CliUsage[], nowSeconds: number): CliUsage[] {
  return list
    .map((u) => ({
      ...u,
      limits: u.limits.filter((l) =>
        l.resets_at !== null ? l.resets_at > nowSeconds : u.at + l.minutes * 60 > nowSeconds
      ),
    }))
    .filter((u) => u.limits.length > 0);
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
