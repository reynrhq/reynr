import type { ReplyCli } from "./terminalText";

/** Something a list can do besides choosing, which only changes what is shown. */
export interface ListAction {
  /** Stays the same while its words change, such as from "all projects" to "this project". */
  id: string;
  /** What the terminal is sent; an arrow is sent the way the terminal wants it now. */
  press: "left" | "right" | (string & {});
  /** The letter that does it together with Ctrl. */
  ctrl?: string;
  ko: string;
  en: string;
}
/** What is left to the terminal: it asks for words, or can't be taken back. */
export interface TerminalHint {
  key: string;
  ko: string;
  en: string;
}

const KEY = /^((?:shift\+tab|ctrl[+-]\w(?: → \w)?|⌃\w|⌥\w|⌥←\/⌥→|⌫\/⌦|F\d+|tab|⇥|space|␣|←\/→|[a-z?/]))\s+(?:to\s+)?(\S.*)$/iu;

/** The keys a page names at its end: "ctrl+a to show all projects" and so on. Those cut off are left out. */
export function hintsIn(footer: string[], cli: ReplyCli): { key: string; words: string }[] {
  // Codex puts only space between them, so its lines are not one sentence.
  const text = footer.map((l) => l.trim()).join(cli === "codex" ? "  " : " ").replace(/^\[|\]$/g, "");
  return text
    .split(/ · |\s{2,}/)
    .map((part) => KEY.exec(part.trim()))
    .filter((m) => m !== null)
    .map((m) => ({ key: m[1].toLowerCase(), words: m[2].trim() }))
    .filter((h) => !h.words.endsWith("…"));
}

type Made = Omit<ListAction, "press"> & { press: string };
const ctrl = (letter: string) => ({ ctrl: letter, press: String.fromCharCode(letter.charCodeAt(0) - 96) });
const tabs = (): Made[] => [
  { id: "tab-before", press: "left", ko: "이전 탭", en: "Previous tab" },
  { id: "tab-after", press: "right", ko: "다음 탭", en: "Next tab" },
];

/** Only what is known to change nothing but the page. Everything else stays with the terminal. */
function actionOf(cli: ReplyCli, key: string, words: string): Made[] | null {
  const says = `${key} ${words}`;
  const value = words.split(":")[1]?.trim() ?? "";
  if (cli === "claude") {
    if (says === "ctrl+a show all projects") return [{ id: "projects", ...ctrl("a"), ko: "모든 프로젝트 보기", en: "Show all projects" }];
    if (/^ctrl\+a only show current (?:repo|project|directory)$/.test(says)) return [{ id: "projects", ...ctrl("a"), ko: "이 프로젝트만 보기", en: "Only this project" }];
    if (says === "ctrl+b show all branches") return [{ id: "branches", ...ctrl("b"), ko: "모든 브랜치 보기", en: "Show all branches" }];
    if (says === "ctrl+b only show current branch") return [{ id: "branches", ...ctrl("b"), ko: "현재 브랜치만 보기", en: "Only this branch" }];
    if (says === "ctrl+w show all worktrees") return [{ id: "worktrees", ...ctrl("w"), ko: "모든 작업 폴더 보기", en: "Show all worktrees" }];
    if (/^ctrl\+w only show current (?:worktree|directory)$/.test(says)) return [{ id: "worktrees", ...ctrl("w"), ko: "이 작업 폴더만 보기", en: "Only this worktree" }];
    if (says === "←/→ switch") return tabs();
    if (says === "r reset to auto") return [{ id: "auto", press: "r", ko: "자동으로 되돌리기", en: "Reset to auto" }];
  }
  // A wide terminal gets the longer words.
  if (cli === "codex" && /^←\/→ (?:change )?option$/.test(says)) return [{ id: "folders", press: "right", ko: "폴더 범위 바꾸기 (Cwd / All)", en: "Switch folders (Cwd / All)" }];
  if (cli === "copilot") {
    if (/^shift\+tab group: \S/.test(says)) return [{ id: "group", press: "\x1b[Z", ko: `묶는 기준: ${value}`, en: `Group: ${value}` }];
    if (says === "ctrl+r rescan providers") return [{ id: "rescan", ...ctrl("r"), ko: "모델 다시 찾기", en: "Look for models again" }];
    if (says === "tab switch tab") return [{ id: "tab-after", press: "\t", ko: "다음 탭", en: "Next tab" }];
    if (says === "r refresh") return [{ id: "refresh", press: "r", ko: "새로 고침", en: "Refresh" }];
    if (/^s sort:\S/.test(says)) return [{ id: "sort", press: "s", ko: `정렬: ${value}`, en: `Sort: ${value}` }];
    if (/^a levels:\S/.test(says)) return [{ id: "levels", press: "a", ko: `단계: ${value}`, en: `Levels: ${value}` }];
    if (/^f finished:\S/.test(says)) return [{ id: "finished", press: "f", ko: `끝난 것: ${value}`, en: `Finished: ${value}` }];
  }
  if (cli === "omp") {
    if (says === "⇥ all projects") return [{ id: "projects", press: "\t", ko: "모든 프로젝트 보기", en: "Show all projects" }];
    if (says === "⇥ current folder") return [{ id: "projects", press: "\t", ko: "이 폴더만 보기", en: "Only this folder" }];
  }
  return null;
}

const WORDS: [RegExp, string][] = [
  [/^rename$/, "이름 바꾸기"],
  [/^preview$/, "미리보기"],
  [/^search$/, "검색"],
  [/^delete$/, "지우기"],
  [/^archive$/, "보관"],
  [/^pin$/, "고정"],
  [/^add$/, "추가"],
  [/^manage$/, "관리"],
  [/^editor$/, "편집기에서 열기"],
  [/^new session$/, "새 대화"],
  [/^new agent$/, "새 에이전트"],
  [/^new$/, "새로 만들기"],
  [/^environments$/, "환경"],
  [/^reorder$/, "순서 바꾸기"],
  [/^kind$/, "종류"],
  [/^learn more$/, "더 알아보기"],
  [/^default$/, "기본값으로"],
];
/** Already in the card, or only about the page itself. */
const IN_CARD = /^(?:enter default\b|\S+ (?:select|save|confirm|apply|continue|choose|view|open|adjust|toggle|on\/off|navigate|scroll|browse|cancel|close|back|exit|quit|decline|help|focus|comfy|exp|accept|jump sections|use this session only|session)\b)/i;

/** What a list offers besides its choices. `page` is all of it, without the conversation above. */
export function offersOf(cli: ReplyCli, footer: string[], page: string[]): { actions: ListAction[]; terminalOnly: TerminalHint[] } {
  const actions: ListAction[] = [];
  const terminalOnly: TerminalHint[] = [];
  const add = (made: Made[]) => made.forEach((a) => !actions.some((b) => b.id === a.id) && actions.push(a));
  for (const { key, words } of hintsIn(footer, cli)) {
    const made = actionOf(cli, key, words);
    if (made) add(made);
    else if (!IN_CARD.test(`${key} ${words}`)) {
      const ko = WORDS.find(([test]) => test.test(words))?.[1] ?? words;
      if (!terminalOnly.some((t) => t.en === words)) terminalOnly.push({ key, ko, en: words });
    }
  }
  if (cli === "claude") {
    const all = page.join("\n");
    const colors = /\(ctrl\+t to (enable|disable)\)/.exec(all)?.[1];
    if (colors) add([{ id: "colors", ...ctrl("t"), ko: colors === "enable" ? "코드 색 켜기" : "코드 색 끄기", en: colors === "enable" ? "Turn on code colors" : "Turn off code colors" }]);
    const ultra = /\bUltracode\s+(on|off)\b/.exec(all)?.[1];
    if (ultra && /\btab to toggle\b/.test(all)) add([{ id: "ultracode", press: "\t", ko: ultra === "on" ? "Ultracode 끄기" : "Ultracode 켜기", en: ultra === "on" ? "Turn off Ultracode" : "Turn on Ultracode" }]);
    // A long page names its keys only at its end, but its tabs are at the top.
    if (/^\s+Settings\s{2,}Status\s{2,}\S/m.test(all)) add(tabs());
  }
  if (page.some((l) => /^\s*(?:⌕ type to search|Type to search\b|🔍 >|❯\s+Search \S+…|>\s*[│┃]?\s*$)/.test(l.replace(/^\s*│/, ""))) && !terminalOnly.some((t) => t.en === "search")) terminalOnly.push({ key: "", ko: "검색", en: "search" });
  return { actions, terminalOnly };
}
