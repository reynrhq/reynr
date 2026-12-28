import { describe, expect, it } from "vitest";
import { pageStart, readList } from "../cliList";
import type { ReplyCli } from "../terminalText";
import screens from "./screens/lists.json";

// The recorded pages of the CLIs, compared with what the chat makes of them. It looks at the words only
// and knows nothing of how they are read, so what is left out without a reason fails here.
const words = (s: string) => [...s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}.\-/]{3,}/gu)].map((m) => m[0].toLowerCase());
/** Left out on purpose. */
const LEFT_OUT = [
  /^\s*(?:⌕|🔍|>|❯\s+Search|Type to (?:search|filter))/, // the search, which stays in the terminal
  /^\s*\d+\s+[-+ ]*\s*(?:function|console|fn |format|\})|Syntax theme:|to toggle$/, // sample code, and what became a button
  /Faster\s+Smarter/, // the ends of the steps
  /\b(?:esc|enter|navigate)\b|⎋|⏎|⌃\w /i, // keys, which cliList.test.ts looks at
  /^\s*(?:\[⎇|@ files|~~~|~\/|▄|❯ Summarize)|^\s*[│ ]*(?:\[⎇|@ files|~~~|❯ Summarize)|^\s*[\w.-]+\s*┃$/, // the sample of the status line; models that can't be used
  /^\s*(?:Model|Name|Session)\s{2,}/, // names of columns
  /^\s*(?:Settings|Current)\s{2,}\S+\s{2,}|^\s*Source:\s+All\b|^\s*Filter: .*Sort:/, // tabs, which have buttons or stay in the terminal
  /^\s*Syntax highlighting (?:enabled|disabled)|^\s+\S+ default · /, // became a button; the line below the box of Codex
];

describe("what the terminal says is in the chat", () => {
  for (const [name, screen] of Object.entries(screens as Record<string, string>)) {
    const cli = name.split(" ")[0] as ReplyCli;
    const list = readList(screen, cli);
    // omp draws two lists side by side, of which the chat shows the one in use.
    if (!list || list.kind === "other" || name.includes("trust") || name.includes("auto") || (cli === "omp" && /models|roles|\/model/.test(name))) continue;
    it(name, () => {
      const lines = screen.split("\n");
      const shown = words(JSON.stringify([list, list.scale]).replace(/\\n/g, " "));
      const missing = lines
        .slice(pageStart(lines, cli))
        .filter((l) => words(l).length > 1 && !LEFT_OUT.some((r) => r.test(l)))
        .filter((l) => words(l).filter((w) => shown.some((s) => s.includes(w) || w.includes(s))).length < words(l).length / 2);
      expect(missing).toEqual([]);
    });
  }
  it("reads the groups of Copilot, also in a short conversation", () => {
    const list = readList((screens as Record<string, string>)["copilot /chronicle"], "copilot");
    expect(list?.items.map((i) => i.label)).toEqual(["Standup", "Search", "Tips", "Cost-tips", "Improve", "Reindex"]);
    expect(list?.items[3].note).toBe("Get personalized tips to reduce token usage and cost");
  });
  it("reads the status line of Copilot, which has a sample with a box below", () => {
    const list = readList((screens as Record<string, string>)["copilot /statusline"], "copilot");
    expect([list?.kind, list?.items.length, list?.items[0].checked, list?.items[3].checked]).toEqual(["list", 14, true, false]);
  });
  it("shows what Copilot says above its models", () => {
    expect(readList((screens as Record<string, string>)["copilot /model said"], "copilot")?.about).toMatch(/COPILOT_MODEL environment variable/);
  });
  it("says that the subagents of Copilot are turned on and off in the terminal", () => {
    const list = readList((screens as Record<string, string>)["copilot /subagents"], "copilot");
    expect(list?.terminalOnly.map((h) => h.key)).toContain("space");
    expect(list?.keys.space).toBe(false);
  });
  it("shows the warning below the permissions of Copilot", () => {
    expect(readList((screens as Record<string, string>)["copilot /permissions"], "copilot")?.after).toMatch(/not a security boundary/);
  });
});
