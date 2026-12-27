import { describe, expect, it } from "vitest";
import { between, currentStep, duration, helperAlive, isCurrent } from "../activity";
import { recordOf } from "../useTurnDiff";
import type { GitCheckpoint, Helper, ReplyTurn, Step } from "../tauri";

const T0 = Date.parse("2026-01-01T00:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const step = (label: string, ended: string | null, kind: Step["kind"] = "run"): Step => ({
  kind, label, detail: null, at: at(0), ended, failed: false,
});
const turn = (from: number, to: number | null): ReplyTurn => ({
  prompt: "", reply: "", at: at(from), ended: to === null ? null : at(to), tools: 0, steps: [], helpers: [], from: 0,
});
const helper = (over: Partial<Helper>): Helper => ({
  id: "a", name: "a", role: null, model: null, at: at(0), ended: at(10), done: false, failed: false, tools: 0, steps: [], ...over,
});

describe("activity", () => {
  it("writes durations the way people say them", () => {
    expect(duration(42_900, "ko")).toBe("42초");
    expect(duration(104_000, "ko")).toBe("1분 44초");
    expect(duration(3_725_000, "en")).toBe("1h 2m");
    expect(between(at(0), at(3))).toBe(3000);
    expect(between(null, at(3))).toBeNull();
  });

  it("shows the unfinished step, not the agents it waits for", () => {
    const steps = [step("a", at(1)), step("b", null), step("agent", null, "agent")];
    expect(currentStep(steps)?.label).toBe("b");
    expect(currentStep([])).toBeNull();
  });

  it("does not show the previous request while the new one is not written yet", () => {
    expect(isCurrent(turn(0, 20), T0 + 100_000)).toBe(false);
    expect(isCurrent(turn(99, null), T0 + 100_000)).toBe(true);
    expect(isCurrent(turn(0, 20), null)).toBe(true);
  });

  it("treats an agent that went quiet as stopped", () => {
    expect(helperAlive(helper({}), true, T0 + 900_000)).toBe(true);
    expect(helperAlive(helper({}), false, T0 + 60_000)).toBe(true);
    expect(helperAlive(helper({}), false, T0 + 900_000)).toBe(false);
    expect(helperAlive(helper({ done: true }), true, T0)).toBe(false);
  });

  const record = (ms: number, together: string[] = []) =>
    ({ ref_name: `r${ms}`, turn: { kind: "turn", command: "/bin/claude", started_ms: T0 + ms, together } }) as unknown as GitCheckpoint;
  it("counts changed lines only from a record that is surely this turn", () => {
    expect(recordOf([record(900)], "claude", turn(0, 5))?.ref_name).toBe("r900");
    expect(recordOf([record(60_000)], "claude", turn(0, 5))).toBeNull();
    expect(recordOf([record(900, ["other"])], "claude", turn(0, 5))).toBeNull();
    expect(recordOf([record(900)], "codex", turn(0, 5))).toBeNull();
    const mine = record(900, ["other"]);
    mine.turn!.session = "s1";
    const other = record(900);
    other.turn!.session = "s2";
    expect(recordOf([mine, other], "claude", turn(0, 5), "s1")).toBe(mine);
    expect(recordOf([mine], "claude", turn(0, 5), "s3")).toBeNull();
    // Two instructions three seconds apart: the change belongs to the second.
    const second = record(3100);
    expect(recordOf([second], "claude", turn(0, 1))).toBeNull();
    expect(recordOf([second], "claude", turn(0, null), undefined, [turn(0, null), turn(3, 5)])).toBeNull();
    expect(recordOf([second], "claude", turn(3, 5))).toBe(second);
  });
  it("puts work that went on with the next message below the last one only", () => {
    // Written at 0, the next one taken up at 2 while a question was open, all of it done at 24.
    const long = record(300);
    long.turn!.ended_ms = Date.parse(at(24));
const used = (from: number, to: number, tools: number) => ({ ...turn(from, to), tools });
    const place = (...all: ReturnType<typeof used>[]) => all.map((t) => recordOf([long], "claude", t, undefined, all) !== null);
    expect(place(used(0, 2, 1), used(2.3, 24, 1))).toEqual([false, true]);
    // Also when the next one came long after the start, or the first one is not read any more.
    expect(place(used(0, 15, 1), used(15, 24, 1))).toEqual([false, true]);
    expect(place(used(15, 24, 1))).toEqual([true]);
    // Two that waited together are taken up at the same moment.
    const together = [{ ...used(2, 2, 0), from: 1 }, { ...used(2, 24, 3), from: 2 }];
    expect(together.map((t) => recordOf([long], "claude", t, undefined, together) !== null)).toEqual([false, true]);
    // One that was only answered changed nothing.
    expect(place(used(0, 15, 1), used(15, 24, 0))).toEqual([true, false]);
    // The next message that came after it was done has its own.
    expect(place(used(0, 24, 1), used(24.1, 30, 1))).toEqual([true, false]);
  });
});
