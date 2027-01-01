import { expect, it } from "vitest";
import { lastMonth, money, ompPercent, yearOf, type ActiveHour } from "../spending";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const hour = (ms: number, cli: ActiveHour["cli"], turns: number, usd = 0): ActiveHour => ({ at: ms, cli, turns, usd });
const now = at(2027, 1, 2, 15);

it("adds up the last 30 days of all CLIs, and says which gave no amount", () => {
  const hours = [
    hour(at(2026, 12, 3, 23), "claude", 9, 9),
    hour(at(2026, 12, 4, 0), "claude", 2, 1.5),
    hour(at(2027, 1, 2, 14), "omp", 1, 0.25),
    hour(at(2027, 1, 1), "codex", 4),
    hour(at(2027, 1, 1), "copilot", 0, 0),
  ];
  expect(lastMonth({ since: 1, hours }, now)).toEqual({ turns: 7, usd: 1.75, silent: ["codex"] });
  expect(lastMonth({ since: 0, hours: [] }, now)).toEqual({ turns: 0, usd: 0, silent: [] });
});

it("puts a year into weeks from Monday, up to today", () => {
  const hours = [hour(at(2027, 1, 2, 9), "claude", 3, 1), hour(at(2027, 1, 2, 10), "omp", 5), hour(at(2026, 12, 31), "codex", 1)];
  const { weeks, months } = yearOf({ since: 1, hours }, now);
  expect(weeks).toHaveLength(53);
  expect(weeks.slice(0, -1).every((w) => w.length === 7)).toBe(true);
  // The 2nd of January 2027 is a Saturday.
  const last = weeks[52];
  expect(last.map((d) => d.turns)).toEqual([0, 0, 0, 1, 0, 8]);
  expect(last.map((d) => d.level)).toEqual([0, 0, 0, 1, 0, 4]);
  expect(last[5].usd).toBe(1);
  expect(new Date(weeks[0][0].day).getDay()).toBe(1);
  expect(months.map((m) => m.month)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
});

it("shows small amounts as what they are", () => {
  expect([0, 0.000132, 0.014, 1.84, 1234.5].map(money)).toEqual(["$0.00", "<$0.01", "$0.01", "$1.84", "$1,234.50"]);
});

it("reads from the box of omp how full its conversation is", () => {
  const bar = (p: string) => ` π > ⬢ Fake > 🗑 ~/work/app > ⑂ main ▶─${p}───────────╎──┃──200K─`;
  expect(ompPercent([bar("0.0%"), "╰─ "])).toBe(0);
  expect(ompPercent([bar("41.3%"), "╰─ "])).toBe(41.3);
  expect(ompPercent(["Coverage is 41.3% now", "╰─ "])).toBeNull();
});
