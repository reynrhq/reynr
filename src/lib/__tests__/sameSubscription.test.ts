import { describe, expect, it } from "vitest";
import { currentUsage, type CliUsage } from "../usage";

const NOW = 1_000_000;
const usage = (cli: CliUsage["cli"], at: number, five: [number, number] | null, week: [number, number], provider?: string): CliUsage => ({
  cli,
  ...(provider ? { provider } : {}),
  at,
  limits: [...(five ? [{ minutes: 300, used_percent: five[0], resets_at: five[1] }] : []), { minutes: 10_080, used_percent: week[0], resets_at: week[1] }],
});
const figures = (list: CliUsage[]) => currentUsage(list, NOW).map((u) => [u.cli, ...u.limits.map((l) => l.used_percent)]);

describe("the same subscription in two CLIs", () => {
  const claude = usage("claude", NOW - 10, [59, NOW + 5_000], [60, NOW + 90_000]);
  it("shows the latest figures for both", () => {
    const omp = usage("omp", NOW - 3_000, [28, NOW + 5_020], [57, NOW + 90_010], "anthropic");
    expect(figures([claude, omp])).toEqual([["claude", 59, 60], ["omp", 59, 60]]);
    expect(currentUsage([claude, omp], NOW)[1].at).toBe(claude.at);
  });
  it("also when omp was the last to be used", () => {
    const omp = usage("omp", NOW - 5, [70, NOW + 5_000], [62, NOW + 90_000], "anthropic");
    expect(figures([claude, omp])).toEqual([["claude", 70, 62], ["omp", 70, 62]]);
  });
  it("also when a window has started over since omp looked", () => {
    const omp = usage("omp", NOW - 3_000, [90, NOW - 100], [57, NOW + 90_000], "anthropic");
    expect(figures([claude, omp])).toEqual([["claude", 59, 60], ["omp", 59, 60]]);
  });
  it("leaves another account and another provider alone", () => {
    const other = usage("omp", NOW - 3_000, [28, NOW + 5_000], [57, NOW + 200_000], "anthropic");
    const codex = usage("omp", NOW - 3_000, [28, NOW + 5_000], [57, NOW + 90_000], "openai-codex");
    expect(figures([claude, other, codex])).toEqual([["claude", 59, 60], ["omp", 28, 57], ["omp", 28, 57]]);
  });
});
