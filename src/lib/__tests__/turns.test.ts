import { describe, expect, it } from "vitest";
import type { Replies, ReplyTurn } from "../tauri";
import { stepsOf, wentOnWith, withEarlierTurns, withKnownTurns } from "../turns";

const turn = (from: number, prompt = `q${from}`, rest: Partial<ReplyTurn> = {}): ReplyTurn => ({
  prompt, reply: "", at: `t${from}`, ended: null, tools: 0, steps: [], helpers: [], from, ...rest,
});
const replies = (turns: ReplyTurn[], end: number, more = true, id = "a"): Replies => ({ id, turns, end, more });
const prompts = (r: Replies | null) => r?.turns.map((t) => t.prompt).join(" ");

describe("turns read in parts", () => {
  it("keeps what was read before", () => {
    const next = withKnownTurns(replies([turn(10), turn(20), turn(30)], 40, false), replies([turn(20), turn(30), turn(40)], 50));
    expect(prompts(next)).toBe("q10 q20 q30 q40");
    expect(next?.more).toBe(false);
  });

  it("starts over when something was missed, or the conversation is another one", () => {
    const known = replies([turn(10), turn(20)], 30);
    expect(prompts(withKnownTurns(known, replies([turn(50)], 60)))).toBe("q50");
    expect(prompts(withKnownTurns(known, replies([turn(25)], 60, true, "b")))).toBe("q25");
    expect(prompts(withKnownTurns(known, replies([turn(15)], 20)))).toBe("q15");
    expect(withKnownTurns(known, null)).toBeNull();
  });

  it("keeps the question of a turn longer than what is read", () => {
    const next = withKnownTurns(replies([turn(10), turn(20, "q20", { tools: 9 })], 90), replies([turn(80, "", { reply: "done", tools: 4 })], 120));
    expect(next?.turns.map((t) => [t.prompt, t.reply, t.tools, t.from])).toEqual([["q10", "", 0, 10], ["q20", "done", 9, 20]]);
  });

  it("puts an earlier page in front", () => {
    const page = replies([turn(1), turn(5, "q5", { tools: 2, reply: "first" })], 10, false);
    expect(prompts(withEarlierTurns(replies([turn(10)], 20), page))).toBe("q1 q5 q10");
    const joined = withEarlierTurns(replies([turn(8, "", { tools: 3, reply: "answer" }), turn(10)], 20), page);
    expect(joined.turns.map((t) => [t.prompt, t.reply, t.tools])).toEqual([["q1", "", 0], ["q5", "answer", 3], ["q10", "", 0]]);
    // Said just before the page ended.
    expect(joined.turns[1].earlier?.map((a) => [a.reply, a.tools])).toEqual([["first", 2]]);
    expect(stepsOf(joined.turns[1]).map((s) => s.label)).toEqual(["first"]);
    expect(joined.more).toBe(false);
    expect(withEarlierTurns(replies([turn(10)], 20), replies([], 0, false)).more).toBe(false);
  });
});

describe("questions beside the conversation", () => {
  const aside = (from: number, at: string) => turn(from, `? ${at}`, { at, aside: true });
  it("stay below a turn that is longer than what is read, each once", () => {
    const known = replies([turn(10), aside(11, "a"), aside(12, "b")], 90);
    const next = withKnownTurns(known, replies([turn(80, "", { reply: "done" }), aside(81, "b"), aside(82, "c")], 120));
    expect(prompts(next)).toBe("q10 ? a ? b ? c");
    expect(next?.turns[0].reply).toBe("done");
  });
  it("do not take the place of the turn that goes on after an earlier page", () => {
    const page = replies([turn(1), turn(5, "q5", { reply: "first" }), aside(6, "a"), aside(7, "b")], 8, false);
    const joined = withEarlierTurns(replies([turn(8, "", { reply: "answer" }), aside(9, "b"), turn(20)], 30), page);
    expect(prompts(joined)).toBe("q1 q5 ? a ? b q20");
    expect(joined.turns[1].reply).toBe("answer");
  });
});

describe("a turn left for the next message", () => {
  const at = (s: number) => new Date(1767000000000 + s * 1000).toISOString();
  it("also counts when the next one waited while it worked", () => {
    expect(wentOnWith({ ended: at(60) }, { at: at(10) })).toBe(true);
    expect(wentOnWith({ ended: at(60) }, { at: at(60) })).toBe(true);
  });
  it("does not count when the next one came later", () => {
    expect(wentOnWith({ ended: at(60) }, { at: at(90) })).toBe(false);
    expect(wentOnWith({ ended: at(60) }, undefined)).toBe(false);
  });
});
