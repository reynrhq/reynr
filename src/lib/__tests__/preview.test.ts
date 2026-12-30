import { describe, expect, it } from "vitest";
import { pathInMessage, quotePath } from "../drop";
import { formatPicks, linkedPath, readPicked } from "../preview";
import { copilotPlan, currentUsage, untilReset, windowName } from "../usage";

describe("dropped paths", () => {
  it("stay one word in the shells of each system", () => {
    expect(quotePath("/Users/a/화면 기록 (1)'s.png", false)).toBe("/Users/a/화면\\ 기록\\ \\(1\\)\\'s.png");
    expect(quotePath("/a/$(x)`y`.md", false)).toBe("/a/\\$\\(x\\)\\`y\\`.md");
    expect(quotePath("C:\\My Files\\a&b.png", true)).toBe('"C:\\My Files\\a&b.png"');
    expect(quotePath("C:\\code\\a.png", true)).toBe("C:\\code\\a.png");
  });
  it("never press keys", () => {
    expect(quotePath("/a/b\r.png", false)).toBeNull();
    expect(quotePath("/a/\x1b[201~.png", false)).toBeNull();
  });
});

describe("links of a document", () => {
  it("lead only to files of the project", () => {
    expect(linkedPath("docs/ko/a.md", "../img/b%20c.png?raw=1")).toBe("docs/img/b c.png");
    expect(linkedPath("docs/a.md", "/README.md#x")).toBe("README.md");
    expect(linkedPath("a.md", "../../etc/passwd")).toBeNull();
    for (const href of ["https://x.y/a.png", "//x.y/a.png", "javascript:alert(1)", "#top", "%zz"]) {
      expect(linkedPath("a.md", href)).toBeNull();
    }
  });
});

describe("things pointed at", () => {
  const raw = { id: 1, name: "button.buy", selector: "main > button", text: "구매\u001b[201~\r", html: "<b>", components: ["Buy", 3], size: "80×32", styles: "", page: "/" };
  it("carry no keys and nothing of another type", () => {
    const picked = readPicked(raw)!;
    expect(picked.text).toBe("구매 [201~ ");
    expect(picked.components).toEqual(["Buy"]);
    expect(readPicked({ ...raw, selector: 5 })).toBeNull();
    expect(readPicked("x")).toBeNull();
  });
  it("are sent with the request first, and skipped without one", () => {
    const picked = readPicked(raw)!;
    const text = formatPicks(true, "http://localhost:3000/", [
      { picked, request: " 더 크게 " },
      { picked: { ...picked, id: 2 }, request: " " },
    ]);
    expect(text).toContain("1. 더 크게\n");
    expect(text).toContain("컴포넌트: Buy");
    expect(text).not.toContain("2. ");
  });
});

describe("usage", () => {
  it("forgets windows that started over", () => {
    const list = [
      { cli: "claude" as const, at: 1000, limits: [{ minutes: 300, used_percent: 90, resets_at: 2000 }, { minutes: 10080, used_percent: 20, resets_at: 9000 }] },
      { cli: "codex" as const, at: 1000, limits: [{ minutes: 1, used_percent: 5, resets_at: null }] },
    ];
    const now = currentUsage(list, 3000);
    expect(now.map((u) => [u.cli, u.limits.map((l) => l.minutes)])).toEqual([["claude", [10080]]]);
  });
  it("reads what Copilot writes below its box", () => {
    const screen = (last: string) => ["  ❯ hello", " ANSWER", " ~/work [⎇ main]", "┃", ` ${last}`, ""];
    expect(copilotPlan(screen("Plan: 25% used                                claude-sonnet-4.5"))).toBe(25);
    expect(copilotPlan(screen("← open sidebar · Plan: 228/300 (76% used) · x"))).toBe(76);
    expect(copilotPlan(screen("Plan: 100% used, resets on Jan 6 at 12 AM"))).toBe(100);
    // What Copilot 1.0.129 writes for a company without a limit, and once the plan is used up.
    expect(copilotPlan(screen("Plan: no limit"))).toBe("no limit");
    expect(copilotPlan(screen("Plan: additional usage (250 of 500 AIC)"))).toBe(100);
    expect(copilotPlan(screen("Plan: additional usage"))).toBe(100);
    expect(copilotPlan(screen("Plan: 5,600/8,000 (70% used)"))).toBe(70);
    expect(copilotPlan(screen("Plan: 4 reqs."))).toBeNull();
    expect(currentUsage([{ cli: "copilot", at: 1000, limits: [], unlimited: true }], 3000)).toHaveLength(1);
    // As on the screen of a company account (Copilot 1.0.129): in the line above the box, whose edges take a line each.
    const above = (plan: string, ...typed: string[]) => ["● MCP Servers reloaded", "", ` ~/Downloads      ${plan} · Run on: This computer ctrl+e change environment`, `╻${"▄".repeat(60)}`, ...["┃", ...typed.map((l) => `┃ ${l}`)].slice(typed.length ? 1 : 0), `╹${"▀".repeat(60)}`, " ← open sidebar · Interactive · Manual Approval · / commands · ? help       Claude Sonnet 5.5", ""];
    expect(copilotPlan(above("Plan: 25/25,000 (0% used)"))).toBe(0);
    expect(copilotPlan(above("Plan: 5,600/8,000 (70% used)", "one", "two", "three"))).toBe(70);
    expect(copilotPlan(above("Plan: no limit"))).toBe("no limit");
    // Said by the agent.
    expect(copilotPlan([" Plan: 10% used", ...above("").slice(1)])).toBeNull();
    // Said further up by the agent.
    expect(copilotPlan([" Plan: 10% used", "a", "b", "c", "d"])).toBeNull();
  });
  it("names times", () => {
    expect([300, 10080, 1440, 90, 43200].map((m) => windowName("ko", m))).toEqual(["5시간", "1주", "1일", "90분", "월"]);
    expect(untilReset("ko", 3 * 3600 + 120)).toBe("3시간 2분 뒤 초기화");
  });
});

describe("a path in a message", () => {
  it("is put in quotes only when it needs them", () => {
    expect(pathInMessage("/a/스크린샷 2026 오전 1.png", false)).toBe('"/a/스크린샷 2026 오전 1.png"');
    expect(pathInMessage("/a/shot.png", false)).toBe("/a/shot.png");
    expect(pathInMessage("C:\\My Files\\a.png", true)).toBe('"C:\\My Files\\a.png"');
    expect(pathInMessage('/a/one "two".png', false)).toBe('/a/one\\ \\"two\\".png');
    expect(pathInMessage("/a/b\r.png", false)).toBeNull();
  });
});
