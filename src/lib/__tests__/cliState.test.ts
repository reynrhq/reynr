import { describe, expect, it, test } from "vitest";
import { cliState, modeName, goToMode, modelName, modesOf } from "../cliState";

// As the real CLIs drew them: Claude Code 2.1.358, Codex 0.180.0, Copilot 1.0.129, omp 19.
const RULE = "─".repeat(84);
const claude = (foot: string) => [" ▐▛███▛█   Claude Code v2.1.358", "▝▜██████▀  Opus 5.6 · API Usage Billing", " ▝▝   ▝▝   ~/work/데모 앱", RULE, "❯ ", RULE, foot];

it("reads the model and the mode of Claude Code", () => {
  expect(cliState(claude("  ⏸ manual mode on · ← for agents"), "claude")).toEqual({ model: "Opus 5.6", mode: "manual mode" });
  expect(cliState(claude("  ⏵⏵ accept edits on (shift+tab to cycle) · ← for agents"), "claude").mode).toBe("accept edits");
  expect(cliState(claude("  ⏸ plan mode on (shift+tab to cycle)"), "claude").mode).toBe("plan mode");
  expect(cliState(["⏺ I turned plan mode on for you", RULE, "❯ ", RULE], "claude")).toEqual({ model: null, mode: null });
});

it("reads those of the others", () => {
  expect(cliState(["› Ask Codex to do anything", "", "  m medium · ~/work/데모 앱", "  ← for agents · ? for shortcuts                          Plan mode (⇧tab to cycle)"], "codex")).toEqual({ model: "m medium", mode: "Plan mode" });
  expect(cliState(["› Ask Codex to do anything", "  gpt-5 high · C:\\work · two m1x2", "  ? for shortcuts"], "codex")).toEqual({ model: "gpt-5 high", mode: "plan mode off" });
  // Too narrow to be sure, and a warning beside it.
  expect(cliState(["› Ask Codex to do anything", "  m default · ~/work/데모 앱", "  ← for agents"], "codex").mode).toBeNull();
  const warns = "  ← for agents · ? for shortcuts               Plan mode · ⚠ 1 warning · f2 to view";
  expect(cliState(["› Ask Codex to do anything", "  m medium · ~/work/데모 앱 · SLOW work", warns], "codex").mode).toBe("Plan mode");
  expect(cliState(["› Ask Codex to do anything", "  m default · ~/work/데모 앱", warns.replace("Plan mode · ", "")], "codex").mode).toBe("plan mode off");
  expect(cliState([" ~/work/데모 앱 [⎇ main]", "┃", " ← open sidebar · Interactive · Manual Approval · / commands      claude-sonnet-4.5"], "copilot")).toEqual({ model: "claude-sonnet-4.5", mode: "Interactive" });
  expect(cliState([" Plan · Manual Approval · ● Waiting for ba… · 78 B ctrl+q enqueue claude-sonnet-4.5"], "copilot")).toEqual({ model: "claude-sonnet-4.5", mode: "Plan" });
  expect(cliState([" π > ⬢ Fake Two > 🗑 work/데모 앱 > ⑂ main ▶─5%───╎──┃──200K─", "╰─ "], "omp")).toEqual({ model: "Fake Two", mode: null });
});

it("names the modes it knows and leaves the others as they are", () => {
  expect(modeName("ko", "accept edits")).toBe("수정은 묻지 않기 (accept edits)");
  expect(["manual mode", "plan mode", "auto mode", "Plan mode", "Autopilot", "plan mode off"].map((m) => modeName("ko", m))).toEqual(["실행 전에 묻기 (manual)", "계획만 세우기 (plan)", "알아서 판단하기 (auto)", "계획만 세우기 (plan)", "끝까지 맡기기 (autopilot)", "계획 모드 꺼짐"]);
  expect(["manual mode", "auto mode", "Autopilot"].map((m) => modeName("en", m))).toEqual(["Ask before acting (manual)", "Auto mode", "Autopilot"]);
  expect(modeName("ko", "turbo mode")).toBe("turbo mode");
});

describe("choosing a mode", () => {
  const cycle = (all: string[], asksAfter = Infinity) => {
    let at = 0;
    return { mode: () => all[at] as string | null, next: async () => void (at = (at + 1) % all.length), asks: () => at >= asksAfter, now: () => all[at] };
  };
  const none = async () => {};
  it("goes on until the CLI says it is there", async () => {
    const cli = cycle(["manual mode", "accept edits", "plan mode", "auto mode"]);
    expect(await goToMode("auto mode", cli, none)).toBe("there");
    expect(cli.now()).toBe("auto mode");
  });
  it("ends where it began when there is no such mode", async () => {
    const cli = cycle(["manual mode", "accept edits", "plan mode"]);
    expect(await goToMode("auto mode", cli, none)).toBe("missing");
    expect(cli.now()).toBe("manual mode");
  });
  it("stops when the CLI asks something or does not follow", async () => {
    expect(await goToMode("Autopilot", cycle(["Interactive", "Plan", "Autopilot"], 1), none)).toBe(null);
    expect(await goToMode("Plan", { mode: () => "Interactive", next: none, asks: () => false }, none)).toBe(null);
  });
  it("has one that is new to the app too", () => {
    expect(modesOf("claude", "bypass permissions")).toContain("bypass permissions");
    expect(modesOf("copilot", "Plan")).toEqual(["Interactive", "Plan", "Autopilot"]);
  });
});

test("the model with how much it thinks", () => {
  expect(modelName("ko", "Claude Sonnet 5.5 · Medium")).toBe("Claude Sonnet 5.5 · 보통");
  expect(modelName("ko", "Opus 5.6 · xhigh")).toBe("Opus 5.6 · 더 높음");
  expect(modelName("ko", "GPT-6.3 Astra high")).toBe("GPT-6.3 Astra · 높음");
  expect(modelName("ko", "Qwen Max")).toBe("Qwen Max");
  expect(modelName("en", "claude-sonnet-4.5")).toBe("claude-sonnet-4.5");
});

test("a model beside signs and in little room", () => {
  expect(cliState([" π > ◔ Opus 5.5 > app > ⑂ main ▶─2%─╎┃─1M─", "╰─"], "omp").model).toBe("Opus 5.5 · low");
  expect(cliState([" π > ⬢ Fake > app > ⑂ main ▶─5%─", "╰─"], "omp").model).toBe("Fake");
  expect(cliState([" ← open sidebar · Interactive · Manual Approval · / commands Claude Haiku 5 · Medium"], "copilot")).toEqual({ model: "Claude Haiku 5 · Medium", mode: "Interactive" });
});
