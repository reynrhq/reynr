import type { FileEntry } from "./tauri";

export interface Mention {
  /** Where the @ stands. */
  start: number;
  query: string;
}

/** The name of a file that is being written after an @, or null. An address such as a@b.dev is none. */
export function mentionAt(text: string, caret: number): Mention | null {
  const found = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return found && { start: caret - found[1].length - 1, query: found[1] };
}

const SHOWN = 50;
/** What fits best first: names that begin with it, then the shorter ones. */
export function bestFiles(files: FileEntry[], query: string): FileEntry[] {
  const wanted = query.toLowerCase();
  const rank = (f: FileEntry) => (f.name.toLowerCase().startsWith(wanted) ? 0 : 1);
  return files
    .filter((f) => f.rel_path.replace(/\\/g, "/").toLowerCase().includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || Number(a.is_dir) - Number(b.is_dir) || a.rel_path.length - b.rel_path.length || a.rel_path.localeCompare(b.rel_path))
    .slice(0, SHOWN);
}
