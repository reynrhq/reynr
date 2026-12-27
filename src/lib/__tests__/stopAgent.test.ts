import { expect, it } from "vitest";
import { claudeBox, handedBack, helpersLeft, ompBox, ompHelpers, ompHandedBack, onlyCommandRuns, waitsForHelpers } from "../stopAgent";

const rule = "─".repeat(60);

it("reads Claude Code's own message box", () => {
  expect(claudeBox(`❯ earlier\n⏺ answer\n${rule}\n❯ 오후 10시에\n  배포해줘  \n${rule}\n  ⏵⏵ auto mode on`)).toBe("오후10시에배포해줘");
  expect(claudeBox(`${rule}\n❯  \n${rule}\n  hint`)).toBe("");
  expect(claudeBox(`❯ earlier\n${rule}\n Do you want to proceed?\n ❯ 1. Yes`)).toBe("");
  expect(claudeBox("nothing here")).toBe("");
});

it("knows which message was handed back", () => {
  const long = Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n");
  expect(handedBack("오후10시에배포", ["다른 말", "오후 10시에\n배포"])).toBe("오후 10시에\n배포");
  expect(handedBack("[Pastedtext#2+13lines]", ["short", long])).toBe(long);
  expect(handedBack("[Pastedtext#2+9lines]", [long])).toBeUndefined();
  expect(handedBack("내가쓰던글", ["다른 말"])).toBeUndefined();
  expect(handedBack("", [""])).toBeUndefined();
});

it("knows a message omp put back, also when only its end is shown", () => {
  const long = Array.from({ length: 30 }, (_, i) => `${i + 1}번째 줄`).join("\n");
  const box = (text: string) => ompBox(` 답변\n π > ⬢ Fake ▶─0.0%──╎┃200K─\n╰─ ${text.split("\n").join("\n   ")}\n\n`);
  expect(box("")).toBe("");
  expect(ompHandedBack(box(""), [long, ""])).toBeUndefined();
  expect(ompHandedBack(box("고쳐 줘\n둘째 줄"), ["다른 말", "고쳐 줘\n둘째 줄"])).toBe("고쳐 줘\n둘째 줄");
  expect(ompHandedBack(box(long.split("\n").slice(14).join("\n")), [long])).toBe(long);
  // Text of the user.
  expect(ompHandedBack(box("30번째 줄"), [long])).toBeUndefined();
});

it("knows what is left running after Claude Code has answered", () => {
  const screen = (last: string) => `❯ go\n⏺ Started\n${last}\n${rule}\n❯\n${rule}\n  ⏸ manual mode on · ↓ to manage`;
  const helpers = screen("✻ Waiting for 2 background agents to finish");
  const command = screen("✻ Churned for 1s · done 오후 10:40 · 1 shell still running");
  expect([waitsForHelpers(helpers), onlyCommandRuns(helpers, "claude")]).toEqual([true, false]);
  expect([waitsForHelpers(command), onlyCommandRuns(command, "claude")]).toEqual([false, true]);
  // Already at the next instruction.
  const next = screen("✻ Churned for 1s · done 오후 10:40 · 1 shell still running\n❯ next\n✳ Thinking… (3s)");
  expect(onlyCommandRuns(next, "claude")).toBe(false);
  expect(waitsForHelpers(screen("✳ Thinking… (3s)"))).toBe(false);
});

it("knows when only a command of Copilot goes on", () => {
  const screen = (last: string) => `❯ go\n ANSWER\n ~/work [⎇ main]\n┃\n ${last}\n`;
  expect(onlyCommandRuns(screen("● Waiting for background shells · 109 B                 claude-sonnet-4.5"), "copilot")).toBe(true);
  expect(onlyCommandRuns(screen("● Waiting for background agents · 378 B ctrl+c stop agents"), "copilot")).toBe(false);
  expect(onlyCommandRuns(screen("◎ Working ctrl+c interrupt"), "copilot")).toBe(false);
});

it("reads which subagents of omp work", () => {
  const tree = [
    " Stopped waiting · 2 background jobs still running (/jobs)",
    " Subagents · 2 running                                                           ⌥A",
    "  ├─ ⟳ Helper1 fix the tests",
    "  └─ ⟳ Helper2 write the docs",
    " π > ⬢ Fake > 🗑 ~/work > ⑂ main",
    "╰─",
  ].join("\n");
  expect(ompHelpers(tree)).toEqual(["Helper1", "Helper2"]);
  expect(helpersLeft(tree, "omp")).toBe(2);
  expect(ompHelpers("Subagents are useful\n  ├─ a b c")).toEqual([]);
});

it("counts the subagents that go on after the answer", () => {
  const claude = (last: string) => `❯ go\n⏺ Started\n${last}\n${rule}\n❯\n${rule}\n  ⏸ manual mode on`;
  expect(helpersLeft(claude("✻ Waiting for 2 background agents to finish"), "claude")).toBe(2);
  expect(helpersLeft(claude("✻ Waiting for 1 background agent to finish"), "claude")).toBe(1);
  expect(helpersLeft(claude("✻ Churned for 1s"), "claude")).toBe(0);
  // The line of before stays further up.
  const before = "✻ Waiting for 2 background agents to finish\n\n";
  expect(helpersLeft(claude(`${before}⏺ Task "a" was stopped by the user\n⏺ Stopped\n✻ Churned for 6s`), "claude")).toBe(0);
  expect(waitsForHelpers(claude(`${before}❯ next\n✳ Thinking… (3s)`))).toBe(false);
  expect(waitsForHelpers(claude(`${before}✻ Churned for 6s`))).toBe(false);
  const copilot = (last: string) => `❯ go\n ANSWER\n ~/work\n┃\n ${last}\n`;
  expect(helpersLeft(copilot("● Waiting for background agents · 378 B ctrl+c stop agents"), "copilot")).toBeNull();
  expect(helpersLeft(copilot("◎ Working ctrl+c interrupt"), "copilot")).toBe(0);
});
