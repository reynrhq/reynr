import { screenLines, type ReplyCli } from "./terminalText";

/** What an error says. omp sends the whole answer of the server, of which only the words are for people. */
export const plainError = (message: string): string =>
  /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(message)?.[1].replace(/\\(.)/g, "$1") ?? message;

/** Why the agent stopped, in the words of the CLI. */
export function failureReason(lines: string[], cli: ReplyCli, message: string | null | undefined): string | null {
  if (message) return plainError(message);
  // The other two only write it on the screen.
  const mark = cli === "codex" ? /^■ (\S.*)$/ : cli === "copilot" ? /^ ✗ (\S.*)$/ : null;
  if (!mark) return null;
  const at = lines.map((l) => mark.test(l)).lastIndexOf(true);
  if (at < 0) return null;
  const text = [mark.exec(lines[at])![1].trim()];
  for (const line of lines.slice(at + 1, at + 4)) {
    const more = (cli === "codex" ? /^(?: {2})?([^\s›■•─].*)$/ : /^ {3}(\S.*)$/).exec(line);
    if (!more) break;
    text.push(more[1].trim());
  }
  return text.join(" ");
}
export const whyStopped = (sessionId: string, cli: ReplyCli, message: string | null | undefined): string | null =>
  failureReason(screenLines(sessionId), cli, message);
