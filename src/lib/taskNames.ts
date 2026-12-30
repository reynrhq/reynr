import { AGENT_CLIS } from "./clis";
import { displaySessionTitle, tr } from "./i18n";
import type { UiLanguage } from "./settings";
import { QUICK_CHAT_PROJECT_ID } from "./sessions";
import { saveJson } from "./storage";

/** Names the user gave to tasks. The session keeps its title, which the background process knows. */
const KEY = "reynr.taskNames.v1";
const MAX = 200;

function load(): [string, string][] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string")
      : [];
  } catch {
    return [];
  }
}

export const savedTaskName = (sessionId: string): string | undefined => load().find(([id]) => id === sessionId)?.[1];

/** An empty name goes back to the original one. Returns what was kept. */
export function saveTaskName(sessionId: string, name: string): string | undefined {
  const kept = name.trim().slice(0, 80) || undefined;
  const others = load().filter(([id]) => id !== sessionId);
  saveJson(KEY, (kept ? [...others, [sessionId, kept]] : others).slice(-MAX));
  return kept;
}

const SHELL_TITLES = ["일반 셸", "Shell"];

export function taskName(lang: UiLanguage, session: { title: string; name?: string; command?: string; ended?: unknown }): string {
  if (session.name) return session.name;
  // An agent that the user started in a plain shell. Its name goes away with it.
  const agent = SHELL_TITLES.includes(session.title) ? AGENT_CLIS.find((c) => c.id === session.command) : undefined;
  // The agent ended and left its shell. While its chat is still there it keeps its name.
  if (!session.command && !session.ended && AGENT_CLIS.some((c) => c.name === session.title || c.short === session.title)) {
    return displaySessionTitle(lang, SHELL_TITLES[0]);
  }
  // Quick questions used to be titled with the short name.
  const short = AGENT_CLIS.find((c) => c.short === session.title && c.id === session.command);
  return (agent ?? short)?.name ?? displaySessionTitle(lang, session.title);
}

/**
 * The folder of a task without a project. Several of them are often open, and its name tells one from
 * another. A name the user gave does that already.
 */
export function folderLabel(lang: UiLanguage, session: { projectId: string; name?: string; cwd: string; folder?: string }): string | null {
  if (session.projectId !== QUICK_CHAT_PROJECT_ID || session.name) return null;
  const path = session.folder ?? session.cwd;
  return shortPath(path) === "~" ? tr(lang, "홈 폴더", "Home folder") : (path.split(/[\\/]/).filter(Boolean).pop() ?? path);
}

/** One line for lists and menus. */
export function taskLabel(lang: UiLanguage, session: Parameters<typeof folderLabel>[1] & Parameters<typeof taskName>[1]): string {
  const folder = folderLabel(lang, session);
  return folder === null ? taskName(lang, session) : `${folder} · ${taskName(lang, session)}`;
}

/** A path with the home folder as "~". */
export const shortPath = (path: string): string => path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)(?=[\\/]|$)/, "~");
