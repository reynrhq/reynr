/**
 * What the user pasted, as an address Git takes: that of a page on GitHub, `owner/name`, or a whole
 * `git clone` line. Null when it is none.
 */
export function cloneAddress(pasted: string): string | null {
  const text = pasted.trim().replace(/^(?:git|gh repo) clone\s+/, "").replace(/^(["'])(.*)\1$/, "$2");
  if (/^[\w-]+\/[\w.-]+$/.test(text)) return `https://github.com/${text}`;
  const url = text.replace(/^http:\/\/(?=github\.com\/)/i, "https://").replace(/^(?=(?:www\.)?github\.com\/)/i, "https://");
  const page = /^(https:\/\/(?:www\.)?github\.com\/[^/\s?#]+\/[^/\s?#]+)(?:[/?#]\S*)?$/i.exec(url);
  if (page) return page[1];
  if (/^https:\/\/(?:www\.)?github\.com(?:\/|$)/i.test(url)) return null;
  return /^(?:https|ssh):\/\/[^/\s]+\/\S*[^/\s]\/?$/i.test(url) || /^[\w.-]+@[\w.-]+:\S+$/.test(url) ? url : null;
}

/** The name Git would give the folder. */
export function cloneName(address: string): string {
  const last = address.replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/i, "").replace(/[<>:"|?*\\]/g, "").replace(/^[.\-\s]+|[.\s]+$/g, "");
}

/** The folder another one is in, with its own kind of slash. */
export function folderAbove(path: string): string {
  const bare = path.replace(/[\\/]+$/, "");
  const at = Math.max(bare.lastIndexOf("/"), bare.lastIndexOf("\\"));
  if (at < 0) return path;
  return at === 0 || /^[A-Za-z]:$/.test(bare.slice(0, at)) ? bare.slice(0, at + 1) : bare.slice(0, at);
}
