import { offersOf } from "../listHints";
import { describe, expect, test, it } from "vitest";
import { markItem, PAGE, readList, sameList, setScale, takeItem, trustedFolder, turnPage, writeField, type CliList, type ListKey } from "../cliList";
import { readQuestion } from "../cliQuestion";
import { usesTab } from "../screenKeys";
import { listIsOpen, type ReplyCli } from "../terminalText";
import questions from "./screens/questions.json";
import steps from "./screens/copilot-models-steps.json";
import ompLevels from "./screens/omp-levels.json";
import screens from "./screens/lists.json";

const read = (name: keyof typeof screens) => readList(screens[name], name.split(" ")[0] as ReplyCli);
const labels = (l: CliList | null) => l?.items.map((i) => i.label);

describe("lists of the real CLIs", () => {
  test("the models, which one is in use, and how much to think", () => {
    const claude = read("claude /model")!;
    expect(labels(claude)).toEqual(["Default (recommended)", "Opus", "Fable", "Sonnet", "Haiku"]);
    expect(claude.items.map((i) => i.used)).toEqual([true, false, false, false, false]);
    expect(claude.items[1].note).toBe("Opus 5.6 · For complex work and everyday tasks · $4/$20 per Mtok");
    expect(claude).toMatchObject({ kind: "list", title: "Select model", current: 0, adjust: "Medium effort (default)", keys: { enter: true, session: true } });
    expect(read("codex /model")).toMatchObject({ title: "Select Model and Effort", current: 0, above: false, below: true });
    expect(labels(read("codex /model"))).toHaveLength(8);
    expect(read("codex effort")).toMatchObject({ title: "Select Reasoning Level for GPT-6.2 Astra", keys: { session: true, save: true } });
    // Those that can't be used are left out.
    expect(labels(read("copilot /model"))).toEqual(["claude-sonnet-4.5"]);
  });
  test("omp has its providers and models side by side, then the roles of a model", () => {
    expect(labels(read("omp models"))?.slice(0, 5)).toEqual(["✦ Roles", "⬢ All models", "● Anthropic", "● Apple Foundation Mode…", "● fake"]);
    expect(read("omp models")).toMatchObject({ title: "Models", current: 1, below: true });
    // From the first model there is nothing above.
    expect(readList(screens["omp models"].replace("❯ ⬢", "  ⬢").replace("│   fake/fake-1", "│ ❯ fake/fake-1"), "omp")).toMatchObject({ current: 0, above: false, below: true });
    expect(read("omp models right")).toMatchObject({ title: "Models", current: 0, items: [{ label: "on-device" }] });
    expect(read("omp roles")?.scale).toMatchObject({ current: 1, steps: expect.arrayContaining(["default", "smol", "slow"]) });
    expect(read("omp roles")?.scale?.set?.slice(0, 2)).toEqual([true, false]);
  });
  test("steps the arrows go through", () => {
    expect(read("claude /effort")).toMatchObject({ kind: "scale", scale: { steps: ["low", "medium", "high", "xhigh", "max"], current: 1 }, keys: { session: true } });
  });
  test("a mark in front, groups, and lines that belong to a choice", () => {
    expect(labels(read("claude /theme"))).toHaveLength(8);
    expect(read("claude /theme")?.items[0]).toMatchObject({ label: "Auto (match terminal)", used: true });
    expect(read("claude /resume")?.items.map((i) => i.label)).toEqual(["hello (Branch)", "hello (Branch) ⑂", "hello"]);
    expect(read("claude /resume")?.items[2].note).toMatch(/^1 minute ago/);
    expect(labels(read("claude /memory"))).toEqual(["User instructions", "Project instructions", "Open auto-memory folder"]);
    expect(read("codex /theme")).toMatchObject({ title: "Select Syntax Theme", current: 7, above: true, below: true });
    expect(read("codex /permissions")?.items[2]).toMatchObject({ label: "Full Access", used: true });
    expect(read("codex /resume")?.items[0]).toMatchObject({ label: "● hello", note: "26s ago" });
    // Codex shows some lists in the middle, with its box still below. Text sent there would choose.
    expect(listIsOpen(screens["codex /memories"])).toBe(true);
    expect(read("codex /memories")).toMatchObject({ title: "Enable memories?", current: 0 });
    expect(labels(read("codex /memories"))).toEqual(["Yes, enable", "Not now"]);
    expect(read("codex /memories")?.items[0].note).toBe("Save on the server for new threads without changing this thread");
    expect(labels(read("copilot /permissions"))).toEqual(["Manual Approval", "Assisted Permissions", "Allow All"]);
    expect(read("copilot /theme")).toMatchObject({ title: "Select a Color Mode", current: 1 });
    expect(labels(read("omp /review"))).toHaveLength(5);
  });
  test("what can be switched", () => {
    expect(read("claude /auto-mode-setup")?.items.map((i) => i.checked)).toEqual([null, true, false, null]);
    expect(read("codex /experimental")?.items.map((i) => i.checked)).toEqual([false, false, false, false]);
    expect(read("copilot /ide")?.items.map((i) => i.checked)).toEqual([true, true]);
    expect(read("copilot sandbox")?.keys.escSaves).toBe(false);
    expect(read("copilot sandbox on")).toMatchObject({ current: 1, keys: { escSaves: true } });
    expect(read("copilot sandbox on")?.items[1].checked).toBe(true);
  });
  test("text to write and pages to read", () => {
    expect(read("claude /add-dir")).toMatchObject({ kind: "text", field: "../other-project" });
    expect(read("codex /rename")).toMatchObject({ kind: "text", field: "hello" });
    expect(read("omp /move")).toMatchObject({ kind: "text", field: "" });
    for (const page of ["claude /status", "copilot /help", "omp /tools"] as const) expect(read(page)?.kind).toBe("read");
    // Tabs and a search in one page are left to the terminal.
    expect(read("claude /config")?.kind).toBe("other");
  });
  test("the questions before the start", () => {
    expect(read("claude trust")).toMatchObject({ title: "Trust this folder?", current: 0 });
    expect(labels(read("claude trust"))).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(labels(read("codex trust"))).toEqual(["Trust and continue", "Back to Agent Command Center"]);
    for (const name of ["claude trust", "codex trust"] as const) expect(trustedFolder(read(name)!)).toMatch(/^\/Users\/me\/\S+\/work\/데모 앱$/);
    expect(trustedFolder(read("claude auto")!)).toBeNull();
    for (const name of ["copilot trust", "copilot trust wide"] as const) {
      expect(read(name)).toMatchObject({ kind: "list", title: "Confirm folder trust", current: 0 });
      expect(labels(read(name))).toEqual(["Yes", "Yes, and remember this folder for future sessions", "No (Esc)"]);
      expect(trustedFolder(read(name)!)).toMatch(/^\/Users\/me\/a+\/reynr-live-\w+\/work\/데모 앱$/);
    }
    // Not all of it is on the screen.
    expect(read("copilot trust narrow")?.items ?? []).toEqual([]);
    expect(labels(read("claude auto"))).toEqual(["Yes, set auto mode as my default permission mode", "No, keep manual mode"]);
  });
  test("a question for permission is never read as a list", () => {
    const all = Object.entries(questions as Record<string, unknown>).flatMap(([name, value]) =>
      (typeof value === "string" ? [value] : Object.values(value as object)).filter((s): s is string => typeof s === "string").map((s) => [name, s] as const)
    );
    let seen = 0;
    for (const [name, screen] of all) {
      for (const cli of ["claude", "codex", "copilot", "omp"] as const) {
        if (!name.startsWith(cli)) continue;
        if (!readQuestion(screen, cli)) continue;
        seen++;
        expect(readList(screen, cli), name).toBeNull();
        // Nor when its start is out of view.
        const rows = screen.split("\n");
        for (let cut = 1; cut < rows.length - 3; cut++) {
          const list = readList(rows.slice(cut).join("\n"), cli);
          if (cli === "claude" || cli === "omp") expect(list, `${name} from line ${cut}`).toBeNull();
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

/** A terminal with a list that moves as the CLIs do. */
function terminal(list: CliList, change: Partial<Record<ListKey, () => void>> = {}) {
  const pressed: ListKey[] = [];
  let typed = "";
  return {
    pressed,
    list,
    read: () => structuredClone(list),
    type: async (text: string) => void ((typed += text), (list.field = typed)),
    press: async (key: ListKey) => {
      pressed.push(key);
      if (change[key]) return change[key]!();
      if (key === "down" && list.current < list.items.length - 1) list.current++;
      if (key === "up" && list.current > 0) list.current--;
      if (key === "right") list.scale!.current++;
      if (key === "left") list.scale!.current--;
      if (key === "clear") list.field = "../other-project";
    },
  };
}
const soon = async () => {};

describe("choosing", () => {
  test("moves one step at a time, and presses Enter only on the choice", async () => {
    const t = terminal(read("claude /theme")!);
    expect(await takeItem(t.read(), 2, t, soon)).toBe(true);
    expect(t.pressed).toEqual(["down", "down", "enter"]);
  });
  test("presses nothing more once another list is there", async () => {
    const t = terminal(read("claude /theme")!, { down: () => void (t.list.items = read("claude /memory")!.items) });
    expect(await takeItem(read("claude /theme")!, 2, t, soon)).toBe(false);
    expect(t.pressed).toEqual(["down"]);
  });
  test("switches with Space", async () => {
    const t = terminal(read("codex /experimental")!);
    await takeItem(t.read(), 1, t, soon);
    expect(t.pressed).toEqual(["down", "space"]);
  });
  test("goes to a step, and marks without taking", async () => {
    const t = terminal(read("claude /effort")!);
    expect(await setScale(t.read(), 3, t, soon)).toBe(true);
    expect(t.pressed).toEqual(["right", "right"]);
    const models = terminal(read("claude /model")!);
    expect(await markItem(models.read(), 1, models, soon)).toBe(true);
    expect(models.pressed).toEqual(["down"]);
  });
  describe("nine at a time", () => {
    /** A terminal with room for `room` of `count` choices, which moves on only when it has to. */
    const long = (count: number, room: number, at = 0, says = true) => {
      let from = Math.max(0, Math.min(at, count - room));
      const pressed: ListKey[] = [];
      return {
        pressed,
        read: (): CliList => ({ ...read("claude /resume")!, items: Array.from({ length: Math.min(room, count) }, (_, i) => ({ label: `c${from + i}`, note: "", checked: null, used: false })), current: at - from, above: !says || from > 0, below: !says || from + room < count }),
        press: async (key: ListKey) => {
          pressed.push(key);
          at = key === "down" ? Math.min(count - 1, at + 1) : Math.max(0, at - 1);
          if (at < from) from = at;
          if (at >= from + room) from = at - room + 1;
        },
      };
    };
    const names = (p: { list: CliList; start: number }) => p.list.items.slice(p.start, p.start + PAGE).map((i) => Number(i.label.slice(1)));
    const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
    for (const says of [true, false])
      for (const [count, room] of [[40, 16], [40, 9], [40, 27], [12, 12], [18, 10], [40, 6], [10, 4]])
        test(`reaches every one of ${count} once, with room for ${room}${says ? "" : ", when the end is not said"}`, async () => {
          const t = long(count, room, 0, says);
          let page = { list: t.read(), start: 0, end: false };
          const size = Math.min(PAGE, room);
          let last = -1;
          for (let i = 0; i < 20 && last < count - 1; i++) {
            const now = names(page);
            expect(now[0]).toBeLessThanOrEqual(last + 1);
            expect(now).toEqual(range(now[0], now[0] + now.length));
            if (now.at(-1)! < count - 1) expect(now).toEqual(range(last + 1, last + 1 + size));
            last = now.at(-1)!;
            if (last < count - 1) page = (await turnPage(page.list, page.start, "down", t, soon))!;
          }
          expect(last).toBe(count - 1);
          let first = names(page)[0];
          for (let i = 0; i < 20 && first > 0; i++) {
            page = (await turnPage(page.list, page.start, "up", t, soon))!;
            expect(names(page).at(-1)! + 1).toBeGreaterThanOrEqual(first);
            expect(names(page)).toHaveLength(size);
            expect(names(page)[0]).toBeLessThan(first);
            first = names(page)[0];
          }
          expect(first).toBe(0);
        });
    test("turns within what the terminal shows without a key", async () => {
      const t = long(18, 18);
      expect(names((await turnPage(t.read(), 0, "down", t, soon))!)).toEqual(range(9, 18));
      expect(t.pressed).toEqual([]);
    });
    test("says so when there was nothing further", async () => {
      const t = long(9, 9, 0, false);
      expect(await turnPage(t.read(), 0, "down", t, soon)).toMatchObject({ start: 0, end: true });
    });
  });
  test("sends what was written only when the terminal shows exactly that", async () => {
    const t = terminal(read("claude /add-dir")!);
    expect(await writeField(t.read(), "~/docs\n", t, soon)).toBe(true);
    expect(t.list.field).toBe("~/docs");
    expect(t.pressed).toEqual(["clear", "enter"]);
    const other = terminal(read("claude /add-dir")!);
    other.type = async () => void (other.list.field = "~/do");
    expect(await writeField(other.read(), "~/docs", other, soon)).toBe(false);
    expect(other.pressed).toEqual(["clear"]);
  });
});

it("offers the Tab key only where the page names it", () => {
  expect(usesTab("  ↓ to navigate · ↑ to switch tabs · esc to go back")).toBe(false);
  expect(usesTab(" ↑/↓ to navigate · shift+tab group: recommended · esc to cancel")).toBe(false);
  expect(usesTab("  ←/→ tabs · enter details · tab toggle · esc close")).toBe(true);
  expect(usesTab("│ ⏎/␣ to change · ⇥ to jump sections · ⎋ to close │")).toBe(true);
});

describe("in a narrow terminal", () => {
  test("the pages of omp are open though their last keys are cut off", () => {
    for (const page of ["omp narrow /model", "omp narrow /resume", "omp narrow /settings"] as const) expect(listIsOpen(screens[page]), page).toBe(true);
    expect(read("omp narrow /model")).toMatchObject({ kind: "list", title: "Models", current: 1, keys: { enter: true } });
    expect(read("omp narrow /resume")?.kind).toBe("other");
  });
  test("a moved edge of omp is no sign that there is more above", () => {
    const right = screens["omp models"].replace("❯ ⬢", "  ⬢").replace("│   fake/fake-1", "│ ❯ fake/fake-1").split("\n");
    const moved = right.map((l) => (/fake\/fake-1/.test(l) ? l.replace(/█ │$/, "█ ││") : l)).join("\n");
    expect(moved).not.toBe(right.join("\n"));
    expect(readList(moved, "omp")).toMatchObject({ above: false, below: true });
  });
  test("a box of omp in the conversation is no page", () => {
    expect(listIsOpen("│ ⏎ something · that goes on… │\n╰──────────╯\n\n π > ⬢ Fake > app ▶─0.0%─╎┃200K─\n╰─ hello")).toBe(false);
  });
  test("the question before the start can take two lines, and so can its answers", () => {
    const list = read("claude narrow start")!;
    expect(list.title).toBe("Make auto mode your default permission mode?");
    expect(labels(list)).toEqual(["Yes, set auto mode as my default permission mode", "No, keep manual mode"]);
    expect(list).toMatchObject({ kind: "list", current: 0 });
  });
});

it("reads all models of omp whichever is marked, with the line it draws below the first", () => {
  const screen = (marked: number) => {
    const row = (left: string, right: string) => `│ ${left.padEnd(27)}│ ${right.padEnd(52)}│`;
    const model = (i: number) => `${i === marked ? "❯" : " "} fake-${i + 1}                              200k ◫  free`;
    const rows = ["  fake · 2 models", "  Kind: ◀ all ▶  chat ┆ tiny ┆ …", "  🔍 >", "", model(0), `  ${"─".repeat(46)}`, model(1), "", "  Fake · 200k ctx"];
    return [`╭─ Models ${"─".repeat(19)}┬${"─".repeat(53)}╮`, ...rows.map((r, i) => row(`  ● Provider ${i}`, r)), `├${"─".repeat(28)}┴${"─".repeat(53)}┤`,
      `│ ⏎ assign roles · ↑/↓ models · ← providers · type to search · ⌥←/⌥→ kind · F5 re… │`, `╰${"─".repeat(82)}╯`].join("\n");
  };
  for (const marked of [0, 1]) {
    const list = readList(screen(marked), "omp")!;
    expect(list.items.map((i) => i.label)).toEqual(["fake-1", "fake-2"]);
    expect([list.current, list.above, list.below]).toEqual([marked, false, false]);
  }
});

describe("what a list can do besides choosing", () => {
  const offers = (name: keyof typeof screens) => read(name)!.actions.map((a) => [a.ko, a.press]);
  const only = (name: keyof typeof screens) => read(name)!.terminalOnly.map((h) => h.ko);
  test("the conversations of Claude Code, also when there are none here", () => {
    expect(offers("claude /resume")).toEqual([["모든 프로젝트 보기", "\x01"], ["현재 브랜치만 보기", "\x02"]]);
    expect(only("claude /resume")).toEqual(["미리보기", "이름 바꾸기", "검색"]);
    expect(read("claude /resume none")).toMatchObject({ kind: "read", about: "  No sessions in this project yet" });
    expect(offers("claude /resume none")).toEqual(offers("claude /resume"));
    expect(offers("claude /resume all").map(([ko]) => ko)).toEqual(["이 프로젝트만 보기", "현재 브랜치만 보기"]);
    expect(offers("claude /resume branch").map(([ko]) => ko)).toEqual(["모든 프로젝트 보기", "모든 브랜치 보기"]);
  });
  test("other pages of Claude Code", () => {
    expect(offers("claude /status")).toEqual([["이전 탭", "left"], ["다음 탭", "right"]]);
    expect(offers("claude /theme")).toEqual([["코드 색 끄기", "\x14"]]);
    expect(offers("claude /theme plain")).toEqual([["코드 색 켜기", "\x14"]]);
    expect(offers("claude /effort")).toEqual([["Ultracode 켜기", "\t"]]);
    expect(offers("claude /effort ultra")).toEqual([["Ultracode 끄기", "\t"]]);
    expect(offers("claude /model")).toEqual([]);
  });
  test("the other CLIs", () => {
    expect(offers("codex /resume")).toEqual([["폴더 범위 바꾸기 (Cwd / All)", "right"]]);
    // As Codex 0.180.0 writes it from about 120 columns on.
    const wide = ["enter resume   ⌃a archive   esc exit   ⌃c exit   tab focus sort/filter   ←/→ change option", "⌃o comfortable view   ⌃t transcript   ⌃e expand   ↑/↓ browse"];
    expect(offersOf("codex", wide, []).actions.map((a) => a.id)).toEqual(["folders"]);
    // Nothing that can't be taken back becomes a button.
    expect(only("codex /resume")).toContain("보관");
    expect(offers("copilot /model")).toEqual([["묶는 기준: recommended", "\x1b[Z"], ["모델 다시 찾기", "\x12"]]);
    expect(offers("copilot /resume")).toEqual([["새로 고침", "r"], ["정렬: last used", "s"]]);
    expect(offers("copilot /tasks")).toEqual([["단계: current", "a"], ["끝난 것: hidden", "f"]]);
    expect(offers("copilot sandbox")).toEqual([["다음 탭", "\t"]]);
    expect(offers("omp /resume")).toEqual([["모든 프로젝트 보기", "\t"]]);
    expect(offers("omp /resume all")).toEqual([["이 폴더만 보기", "\t"]]);
    // The folder below a conversation can't be chosen.
    expect(labels(read("omp /resume all"))).toHaveLength(1);
    expect(read("omp /resume all")?.items[0].note).toMatch(/\/work\//);
    expect(only("omp /resume")).toEqual(["지우기", "이름 바꾸기", "고정", "검색"]);
  });
  test("a question before the start offers nothing else", () => {
    for (const name of ["claude trust", "codex trust", "copilot trust"] as const) expect(read(name)).toMatchObject({ actions: [], terminalOnly: [] });
  });
});

test("Codex asks in which folder a conversation of another one goes on", () => {
  const screen = `
  Working directory · resume

  Session = latest cwd recorded in the resumed session
  Current = your current working directory

› 1. Use session directory (/private/tmp/a/
     home)
  2. Use current directory (/private/tmp/a/home/work/
     shop)
  3. Always use session directory
  4. Always use current directory

  enter continue · esc use session · ⌃c quit`;
  expect(listIsOpen(screen)).toBe(true);
  expect(readList(screen, "codex")).toMatchObject({ kind: "list", title: "Working directory · resume", current: 0, actions: [], terminalOnly: [] });
  expect(labels(readList(screen, "codex"))).toHaveLength(4);
});

describe("a list longer than the terminal", () => {
  const names = (page: string) => read(page as keyof typeof screens)!.items.map((i) => /copy\d\d/.exec(i.label)?.[0] ?? i.label);
  it("has each conversation of Claude Code once, with its time below it", () => {
    for (const page of ["claude long top", "claude long middle", "claude long bottom", "claude short top", "claude short middle", "claude short bottom"]) {
      const list = read(page as keyof typeof screens)!;
      expect(names(page), page).toSatisfy((all: string[]) => all.length > 3 && new Set(all).size === all.length && all.every((n) => /^copy\d\d$/.test(n)));
      expect(list.items.every((i) => /^\d seconds ago · main · /.test(i.note)), page).toBe(true);
      expect([list.title, list.about], page).toEqual(["Resume session", ""]);
      expect([list.above, list.below], page).toEqual([!page.endsWith("top"), true]);
    }
  });
  it("is the same list wherever the mark is", () => {
    const top = screens["claude short top"];
    const next = top.replace("(1 of 39)", "(2 of 39)").replace("❯ copy39", "  copy39").replace("    copy38", "  ❯ copy38");
    expect(sameList(readList(top, "claude"), readList(next, "claude"))).toBe(true);
    expect(readList(next, "claude")!.current).toBe(1);
  });
  it("of omp has no bar in its words", () => {
    const list = read("omp long top" as keyof typeof screens)!;
    expect(list.items).toHaveLength(27);
    expect(list.items.every((i) => !/[│█]/.test(i.label + i.note))).toBe(true);
    expect([list.above, list.below]).toEqual([true, false]);
  });
  it("of Copilot is read as the short one is", () => {
    expect(names("copilot long top")).toHaveLength(26);
    expect(read("copilot long bottom" as keyof typeof screens)).toMatchObject({ kind: "list", current: 25, below: true });
  });
});

// From the real Copilot with a made-up account. Only the group of Fusion is put together from how it
// draws that, since the account would need to have it.
describe("the models of an account in Copilot", () => {
  const usable = ["Claude Sonnet 5.5 (default)", "Claude Opus 5.5", "Claude Haiku 5", "GPT-5.4", "GPT-5.4 mini"];
  it("are all there, without the names of the columns and groups", () => {
    const list = read("copilot models")!;
    expect(labels(list)).toEqual(usable);
    expect(list).toMatchObject({ kind: "list", title: "Select model", current: 0, above: false });
    expect(list.items[0]).toMatchObject({ used: true, note: "1x     Medium" });
    expect(labels(read("copilot models wide"))).toEqual(usable);
    expect(read("copilot models wide")!.below).toBe(false);
  });
  it("come below Fusion, which stands alone in the first group", () => {
    const list = read("copilot models fusion")!;
    expect(labels(list)).toEqual(["Copilot Fusion", ...usable]);
    expect(list).toMatchObject({ title: "Select model", current: 0 });
    expect(list.items[0]).toMatchObject({ used: true, note: "Standard" });
  });
  it("go on above and below in a small window, up to those that can't be used", () => {
    expect(read("copilot models middle")).toMatchObject({ above: true, below: true });
    expect(read("copilot models end")).toMatchObject({ above: true, below: false });
    expect(labels(read("copilot models end"))!.at(-1)).toBe("GPT-5.4 mini");
  });
  // A small window: one screen for each step down. The list moves under the mark, which stays in the middle.
  const window = () => {
    let at = 0;
    return {
      read: () => readList(steps[at], "copilot"),
      press: async (key: ListKey) => void (at = Math.max(0, Math.min(steps.length - 1, at + (key === "down" ? 1 : key === "up" ? -1 : 0)))),
    };
  };
  it("are turned page by page to the last one, none left out", async () => {
    const terminal = window();
    let at = { list: terminal.read()!, start: 0 };
    const seen = () => labels(at.list)!.slice(at.start, at.start + PAGE);
    const all = seen();
    for (let next; (next = await turnPage(at.list, at.start, "down", terminal, async () => {})); ) all.push(...((at = next), seen()));
    expect(all).toHaveLength(22);
    expect(new Set(all).size).toBe(22);
    expect(all.at(-1)).toBe("GPT-5.4 mini");
    const back = [...seen()];
    for (let next; at.list.above && (next = await turnPage(at.list, at.start, "up", terminal, async () => {})) && !next.end; ) back.unshift(...((at = next), seen()));
    expect(back).toEqual(all);
  });
  it("can be marked also where the list moves", async () => {
    const terminal = window();
    const list = terminal.read()!;
    expect(await markItem(list, 6, terminal, async () => {})).toBe(true);
    const now = terminal.read()!;
    expect(now.items[now.current].label).toBe(list.items[6].label);
  });
});

it("knows that omp still asks how much a model shall think", () => {
  for (const [name, screen] of Object.entries(ompLevels)) expect(listIsOpen(screen), name).toBe(true);
});
