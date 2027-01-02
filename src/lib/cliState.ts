import { tr } from "./i18n";
import type { UiLanguage } from "./settings";
import type { ReplyCli } from "./terminalText";

export interface CliState {
  /** In the words of the CLI. Null when the screen does not say it now. */
  model: string | null;
  mode: string | null;
}

const OMP_LEVELS: Record<string, string> = { "⦸": "off", "⟳": "auto", "◔": "low", "◑": "medium", "◒": "high", "◕": "xhigh", "◉": "max" };

/** What a CLI says about itself in the lines around its box. Nothing is assumed when it isn't there. */
export function cliState(lines: string[], cli: ReplyCli): CliState {
  const written = lines.map((l) => l.trimEnd()).filter((l) => l.trim());
  const foot = written.slice(-6);
  const last = (pattern: RegExp, all = foot) => all.map((l) => pattern.exec(l)).filter((m) => m !== null).pop() ?? null;
  switch (cli) {
    case "claude": {
      const mode = last(/^\s*(?:⏸|⏵+)\s+(\S.*?) on(?:\s|$)/)?.[1] ?? null;
      // Its first screen says it. Later the status line does, which `shownModel` reads.
      const name = written.findIndex((l) => /Claude Code v\d/.test(l));
      const model = name < 0 ? null : (/^[^\p{L}]*(\p{L}.*?)(?: with \S+ effort)? · /u.exec(written[name + 1] ?? "")?.[1] ?? null);
      return { model, mode };
    }
    case "codex": {
      const model = last(/^ {2}(\S[^·]*?) · (?:~|\/|[A-Za-z]:\\)/)?.[1] ?? null;
      const plan = last(/(?:^|\s)(Plan mode)(?:\s|$)/)?.[1];
      // It names only this one. In a narrow terminal it leaves words out, and this hint goes before the name does.
      const roomy = last(/^\s.*\? for shortcuts(?:\s|$)/);
      return { model, mode: plan ?? (model && roomy ? "plan mode off" : null) };
    }
    case "copilot": {
      // In a narrow terminal only one space is left before the model.
      const line = last(/(?:^|\s)(Interactive|Plan|Autopilot) · .*?(?:\/ commands\s+|\s{2,})(\S+(?: \S+)*)$/) ?? last(/(?:^|\s)(Interactive|Plan|Autopilot) · .* (\S+)$/);
      return { model: line?.[2] ?? null, mode: line?.[1] ?? null };
    }
    case "omp":
    {
      // The sign before a model that thinks says how much.
      const model = last(/ > (\S) (.+?) > /);
      const level = model && OMP_LEVELS[model[1]];
      return { model: model ? model[2] + (level ? ` · ${level}` : "") : null, mode: null };
    }
    case "agy": {
      // At the end of the last line, and after it what runs in the background. Of its modes it leaves out only the one that asks.
      const line = / {2,}(?:(auto|plan|accept-edits) · )?(\S[^·]*?)( · (?:minimal|low|medium|high|xhigh|max))?(?: · (?:⚑ )?\d+ .*)?$/.exec(written[written.length - 1] ?? "");
      return line ? { model: line[2] + (line[3] ?? ""), mode: line[1] ?? "default" } : { model: null, mode: null };
    }
  }
}

const MODES: Record<string, [ko: string, en: string]> = {
  "manual mode": ["실행 전에 묻기", "Ask before acting"],
  "accept edits": ["수정은 묻지 않기", "Edit without asking"],
  "plan mode": ["계획만 세우기", "Plan only"],
  "plan mode off": ["계획 모드 꺼짐", "Plan mode off"],
  "auto mode": ["알아서 판단하기", "Auto mode"],
  "bypass permissions": ["모두 묻지 않기", "Never ask"],
  default: ["실행 전에 묻기", "Ask before acting"],
  "accept-edits": ["수정은 묻지 않기", "Edit without asking"],
  auto: ["알아서 판단하기", "Auto mode"],
  interactive: ["대화하며 하기", "Interactive"],
  plan: ["계획만 세우기", "Plan only"],
  autopilot: ["끝까지 맡기기", "Autopilot"],
};
/** With the CLI's own word for it, as in the terminal. One that is new to the app keeps only that name. */
export function modeName(lang: UiLanguage, mode: string): string {
  const known = MODES[mode.toLowerCase()];
  if (!known) return mode;
  const name = tr(lang, ...known);
  const own = mode.toLowerCase().replace(/ mode(?: off)?$/, "");
  return mode === "plan mode off" || name.toLowerCase().includes(own) ? name : `${name} (${own})`;
}

/** The modes each CLI goes through, in its order. One that is not offered here now is found out when it is chosen. */
const CHOICES: Partial<Record<ReplyCli, string[]>> = {
  claude: ["manual mode", "accept edits", "plan mode", "auto mode"],
  codex: ["plan mode off", "Plan mode"],
  copilot: ["Interactive", "Plan", "Autopilot"],
  agy: ["default", "accept-edits", "plan", "auto"],
};
export const modesOf = (cli: ReplyCli, now: string): string[] => {
  const all = CHOICES[cli] ?? [];
  return all.some((m) => same(m, now)) ? all : [...all, now];
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * Goes on from mode to mode as Shift+Tab does, until the CLI says it is in the one that was chosen.
 * "missing": it came round without it. Null: the CLI did not follow, or asks something now.
 */
export async function goToMode(target: string, cli: { mode: () => string | null; next: () => Promise<void>; asks: () => boolean }, wait = pause): Promise<"there" | "missing" | null> {
  const start = cli.mode();
  if (start === null) return null;
  if (same(start, target)) return "there";
  for (let at = start, i = 0; i < 8; i++) {
    if (cli.asks()) return null;
    await cli.next();
    let now: string | null = null;
    for (let n = 0; n < 40 && (now === null || same(now, at)); n++) {
      await wait(50);
      now = cli.mode();
    }
    if (now === null || same(now, at)) return null;
    if (same(now, target)) return "there";
    if (same(now, start)) return "missing";
    at = now;
  }
  return null;
}

const LEVEL_NAMES: Record<string, [ko: string, en: string]> = {
  inherit: ["기본값", "Default"],
  off: ["끔", "Off"],
  auto: ["자동", "Auto"],
  none: ["없음", "None"],
  minimal: ["최소", "Minimal"],
  low: ["낮음", "Low"],
  medium: ["보통", "Medium"],
  high: ["높음", "High"],
  xhigh: ["더 높음", "Extra high"],
  "extra high": ["더 높음", "Extra high"],
  max: ["최대", "Max"],
  ultra: ["울트라", "Ultra"],
};
/** How much a model thinks. A word that is new to the app stays as it is. */
export const levelName = (lang: UiLanguage, level: string): string => {
  const known = LEVEL_NAMES[level.toLowerCase()];
  return known ? tr(lang, ...known) : level;
};
/** The model, with how much it thinks where the CLI says so. */
export function modelName(lang: UiLanguage, model: string): string {
  // Codex puts only a space before it.
  const at = / · ([\w ]+)$/.exec(model) ?? / (none|minimal|low|medium|high|xhigh|max|ultra)$/.exec(model);
  return at && LEVEL_NAMES[at[1].toLowerCase()] ? `${model.slice(0, at.index)} · ${levelName(lang, at[1])}` : model;
}

/** Shift+Tab, with which these CLIs go to their next mode. omp changes how much it thinks with it. */
export const NEXT_MODE = "\x1b[Z";
