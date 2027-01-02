import { offersOf } from "../listHints";
import { describe, expect, test, it } from "vitest";
import { foldOf, folded, toggleFold, isPartOf, isUnset, markInWhole, readWhole, findLevels, levelOf, setLevel, markItem, PAGE, readList, sameList, setScale, takeItem, trustedFolder, pageAfterMark, turnPage, type CliList, type ListKey } from "../cliList";
import { readQuestion } from "../cliQuestion";
import { listIsOpen, type ReplyCli } from "../terminalText";
import questions from "./screens/questions.json";
import steps from "./screens/copilot-models-steps.json";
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
    // A long name has only one space behind it.
    const long = screens["omp models right"].replace("on-device                           4.1k ◫", "Anthropic/claude-haiku-4-5-202510… 200k ◫");
    expect(readList(long, "omp")?.items[0]).toMatchObject({ label: "Anthropic/claude-haiku-4-5-202510…", note: expect.stringContaining("200k ◫") });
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
  return {
    pressed,
    list,
    read: () => structuredClone(list),
    press: async (key: ListKey) => {
      pressed.push(key);
      if (change[key]) return change[key]!();
      if (key === "down" && list.current < list.items.length - 1) list.current++;
      if (key === "up" && list.current > 0) list.current--;
      if (key === "right") list.scale!.current++;
      if (key === "left") list.scale!.current--;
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
    const long = (count: number, room: number, at = 0, says = true, strides = false) => {
      let from = Math.max(0, Math.min(at, count - room));
      const pressed: ListKey[] = [];
      return {
        pressed,
        strides,
        read: (): CliList => ({ ...read("claude /resume")!, items: Array.from({ length: Math.min(room, count) }, (_, i) => ({ label: `c${from + i}`, note: "", used: false })), current: at - from, above: !says || from > 0, below: !says || from + room < count }),
        press: async (key: ListKey, times = 1) => {
          pressed.push(key);
          at = key === "down" ? Math.min(count - 1, at + times) : Math.max(0, at - times);
          if (at < from) from = at;
          if (at >= from + room) from = at - room + 1;
        },
      };
    };
    const names = (p: { list: CliList; start: number }) => p.list.items.slice(p.start, p.start + PAGE).map((i) => Number(i.label.slice(1)));
    const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
    for (const strides of [false, true]) for (const says of [true, false])
      for (const [count, room] of [[40, 16], [40, 9], [40, 27], [12, 12], [18, 10], [40, 6], [10, 4]])
        test(`reaches every one of ${count} once, with room for ${room}${says ? "" : ", when the end is not said"}${strides ? ", several steps at once" : ""}`, async () => {
          const t = long(count, room, 0, says, strides);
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

describe("the providers of omp that are not set up", () => {
  test("are read from the left, though a login at the right has a mark too", () => {
    const login = read("omp models login")!;
    expect(login).toMatchObject({ kind: "list", title: "Models", lacks: "login", below: true });
    expect(login.items[login.current].label).toBe("○ Abliteration");
    expect(login.after).toMatch(/^Abliteration has no credentials configured\nSet ABLITERATION_API_KEY/);
    const key = read("omp models key")!;
    expect(key).toMatchObject({ kind: "list", lacks: "key" });
    expect(key.items[key.current].label).toBe("○ AIML API");
    expect(key.after).not.toMatch(/catalog|Qwen/);
    // A wide name moves the edge.
    expect(read("omp models last")!.items.at(-1)!.label).toBe("○ Zhipu Coding Plan (智…");
    expect(read("omp models roles")).toMatchObject({ kind: "list", current: 0, above: false });
    expect(read("omp models")!.lacks).toBeUndefined();
    expect([isUnset(login, login.current), isUnset(login, 1)]).toEqual([true, false]);
  });
  // As the real one: 26 of them fit, the list moves under the mark, and after the last comes the first.
  test.each([0, 2])("are all reached page by page, and the last one is the end (half drawn for %s looks)", async (half) => {
    const names = ["✦ Roles", "⬢ All models", "● Anthropic", "● fake", ...Array.from({ length: 90 }, (_, i) => `○ Provider ${i + 1}`)];
    let at = 1;
    let top = 0;
    const seen: string[] = [];
    // The mark is drawn first, and the lines above it a moment later.
    let old = 0;
    let looks = 0;
    const screen = () => {
      const right = names[at].startsWith("○") ? [`  ${names[at].slice(2)} · not configured`, "", `  ${names[at].slice(2)} has no credentials configured`, "", "  Set A_KEY in your environment", ...(at % 7 ? ["  ❯ Log in with OAuth (⏎)"] : []), "", "  3 models in catalog:", "    one"] : ["  All available models", "", "", "", "  fake-1"];
      const keys = at === 0 ? "↑/↓ providers · ⏎/→ roles · ⌥←/⌥→ tabs · ⎋ close" : names[at].startsWith("○") ? (at % 7 ? "⏎ log in · ↑/↓ providers · ⎋ close" : "↑/↓ providers · ⎋ close") : "⏎/→ models · ↑/↓ providers · type to search · ⎋ close";
      const rows = names.slice(top, top + 26).map((n, i) => (looks > 0 && i < 12 ? names[old + i] : n)).map((n, i) => `│ ${top + i === at ? "❯" : " "} ${n.padEnd(25)}│${(right[i] ?? "").padEnd(54)}│`);
      return [`╭─ Models ${"─".repeat(19)}┬${"─".repeat(54)}╮`, ...rows, `├${"─".repeat(28)}┴${"─".repeat(54)}┤`, `│ ${keys.padEnd(82)}│`, `╰${"─".repeat(83)}╯`].join("\n");
    };
    const terminal = {
      read: () => {
        const list = readList(screen(), "omp");
        looks--;
        return list;
      },
      press: async (key: string, times = 1) => {
        expect(key).not.toBe("enter");
        old = top;
        looks = half;
        at = (at + (key === "down" ? times : -times) + names.length) % names.length;
        top = Math.max(0, Math.min(at < top ? at : at >= top + 26 ? at - 25 : top, names.length - 26));
      },
    };
    let list = terminal.read()!;
    let start = 0;
    for (let n = 0; n < 30; n++) {
      seen.push(...list.items.slice(start, start + PAGE).map((i) => i.label));
      const next = await turnPage(list, start, "down", terminal, async () => {});
      if (!next) break;
      [list, start] = [next.list, next.start];
      if (next.end) {
        seen.push(...list.items.slice(start, start + PAGE).map((i) => i.label));
        break;
      }
    }
    expect([...new Set(seen)]).toEqual(names);
    expect(at).toBe(names.length - 1);
    // And all the way back.
    const back: string[] = [];
    for (let n = 0; n < 30; n++) {
      back.push(...list.items.slice(start, start + PAGE).map((i) => i.label));
      const next = await turnPage(list, start, "up", terminal, async () => {});
      if (!next) break;
      [list, start] = [next.list, next.start];
    }
    expect(new Set(back)).toEqual(new Set(names));
    expect(list.items[start].label).toBe("✦ Roles");
  });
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
  test("how much Claude Code thinks", () => {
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
  const window = (strides = false) => {
    let at = 0, sent = 0;
    return {
      strides,
      sent: () => sent,
      read: () => readList(steps[at], "copilot"),
      press: async (key: ListKey, times = 1) => {
        sent++;
        at = Math.max(0, Math.min(steps.length - 1, at + (key === "down" ? times : key === "up" ? -times : 0)));
      },
    };
  };
  it.each([false, true])("are turned page by page to the last one, none left out (several steps at once: %s)", async (strides) => {
    const terminal = window(strides);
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
    if (strides) expect(terminal.sent()).toBeLessThan(26);
  });
  it("are put together from the top to the end, wherever the mark was", async () => {
    for (const start of [0, 9, 21]) {
      const terminal = window(true);
      await terminal.press("down", start);
      const whole = (await readWhole(terminal, () => false, async () => {}))!;
      expect(labels(whole)).toHaveLength(22);
      expect(new Set(labels(whole)).size).toBe(22);
      expect(labels(whole)!.at(-1)).toBe("GPT-5.4 mini");
      // It ends on the one in use, so that its levels can be changed.
      expect(whole.items[whole.current].used).toBe(true);
      for (const i of [21, 3, 12, 0]) {
        expect(await markInWhole(whole, i, terminal, async () => {})).toBe(true);
        const now = terminal.read()!;
        expect(now.items[now.current].label).toBe(whole.items[i].label);
      }
    }
  });
  it("are put together also where only one or two of them fit", async () => {
    for (const room of [1, 2, 3]) {
      let at = 5;
      const names = Array.from({ length: 12 }, (_, i) => `m${i}`);
      const terminal = {
        strides: true,
        read: () => {
          const from = Math.min(Math.max(0, at - room + 1), names.length - room);
          return { ...readList(steps[0], "copilot")!, items: names.slice(from, from + room).map((label) => ({ label, note: "", used: label === "m4" })), current: at - from, above: from > 0, below: from + room < names.length };
        },
        press: async (key: ListKey, times = 1) => void (at = Math.max(0, Math.min(names.length - 1, at + (key === "down" ? times : -times)))),
      };
      const whole = await readWhole(terminal, () => false, async () => {});
      expect(labels(whole), `room for ${room}`).toEqual(names);
      expect(at).toBe(4);
    }
  });
  it("are read again when the order is another one, as after a choice", async () => {
    const terminal = window(true);
    const whole = (await readWhole(terminal, () => false, async () => {}))!;
    await terminal.press("down", 9);
    const part = terminal.read()!;
    expect(isPartOf(part, whole)).toBe(true);
    expect(isPartOf({ ...part, items: [part.items[3], ...part.items.filter((_, i) => i !== 3)] }, whole)).toBe(false);
  });
  it("sends no key any more once the list was closed", async () => {
    const terminal = window(true);
    let open = true, sent = 0;
    const closing = { ...terminal, read: () => (open ? terminal.read() : null), press: async (key: ListKey, times?: number) => void (sent++, sent === 2 ? (open = false) : await terminal.press(key, times)) };
    expect(await readWhole(closing, () => false, async () => {})).toBeNull();
    expect(sent).toBe(2);
  });
  it.each([false, true])("can be marked also where the list moves (several steps at once: %s)", async (strides) => {
    const terminal = window(strides);
    const list = terminal.read()!;
    expect(await markItem(list, 6, terminal, async () => {})).toBe(true);
    const now = terminal.read()!;
    expect(now.items[now.current].label).toBe(list.items[6].label);
  });
});

describe("how much a model thinks", () => {
  const LADDER = ["Low", "Medium", "High", "Max"];
  /** The real list with another word in it, as the arrows change it. They stop at both ends. */
  const ladder = (start: string) => {
    let at = LADDER.indexOf(start);
    const pressed: ListKey[] = [];
    const read = () => readList(screens["copilot models"].replace("← Medium →", `← ${LADDER[at]} →`), "copilot");
    const press = async (key: ListKey) => {
      pressed.push(key);
      at = Math.max(0, Math.min(LADDER.length - 1, at + (key === "right" ? 1 : key === "left" ? -1 : 0)));
    };
    return { read, press, pressed, now: () => LADDER[at] };
  };
  const none = async () => {};
  it("is read from the marked model of Copilot and from the line of Claude Code", () => {
    expect(levelOf(read("copilot models"))).toBe("medium");
    expect(levelOf(read("claude /model"))).toBe("medium");
    // How Fusion routes is no such level.
    expect(read("copilot models fusion")!.adjust).toBe("Standard");
    expect(levelOf(read("copilot models fusion"))).toBe(null);
  });
  it("is found out without changing it", async () => {
    const terminal = ladder("Medium");
    expect(await findLevels(terminal, () => false, none)).toEqual(["low", "medium", "high", "max"]);
    expect(terminal.now()).toBe("Medium");
  });
  it("is found out also where the last one is followed by the first, as in omp", async () => {
    const all = ["inherit", "off", "auto", "low", "medium", "high", "xhigh", "max"];
    let at = 5;
    const omp = {
      read: () => readList(screens["omp levels"].replace("[ ◒ high ]", `[ ◒ ${all[at]} ]`), "omp"),
      press: async (key: ListKey) => void (at = (at + (key === "right" ? 1 : all.length - 1)) % all.length),
    };
    expect(await findLevels(omp, () => false, none)).toEqual(all);
    expect(all[at]).toBe("high");
  });
  it("is put back also when that is stopped on the way", async () => {
    const terminal = ladder("Medium");
    expect(await findLevels(terminal, () => terminal.pressed.length > 0, none)).toBe(null);
    expect(terminal.now()).toBe("Medium");
  });
  it("goes to the one that was chosen, and says so when a model lacks it", async () => {
    const terminal = ladder("Low");
    expect(await setLevel("max", terminal, none)).toBe(true);
    expect(terminal.now()).toBe("Max");
    expect(await setLevel("xhigh", terminal, none)).toBe(false);
  });
});

it("knows that omp still asks how much a model shall think", () => {
  for (const [name, level] of [["omp levels", "high"], ["omp levels right", "xhigh"], ["omp levels left", "low"], ["omp levels wide", "high"], ["omp levels wide right", "xhigh"]] as const) {
    expect(listIsOpen(screens[name]), name).toBe(true);
    expect([levelOf(read(name)), read(name)!.title], name).toEqual([level, "default · claude-opus-5-5"]);
  }
});

describe("the page once its first choice was marked", () => {
  const list = (names: string[]) => ({ kind: "list", title: "Select model", items: names.map((label) => ({ label })) }) as unknown as CliList;
  // Copilot with five models: at the last one its list has moved up, and marking the first of those moves it back.
  const moved = list(["Haiku", "GPT", "mini"]), back = list(["Sonnet", "Opus", "Haiku", "GPT", "mini"]);
  it("goes by what the terminal shows then", () => {
    expect(pageAfterMark({ list: moved, start: 0, end: true }, 0, back, "down")).toEqual({ list: back, start: 0, mark: 2 });
  });
  it("begins with the marked one when more follows", () => {
    const long = list(Array.from({ length: 20 }, (_, i) => `m${i}`));
    expect(pageAfterMark({ list: list(["m5", "m6"]), start: 0, end: false }, 0, long, "down")).toMatchObject({ start: 5, mark: 5 });
    expect(pageAfterMark({ list: list(["m5", "m6"]), start: 0, end: false }, 1, long, "up")).toMatchObject({ start: 0, mark: 6 });
  });
  it("stays as it is when nothing moved or nothing can be read", () => {
    const turned = { list: back, start: 1, end: false };
    expect(pageAfterMark(turned, 1, back, "down")).toEqual({ list: back, start: 1, mark: 1 });
    expect(pageAfterMark(turned, 1, null, "down")).toEqual({ list: back, start: 1, mark: 1 });
  });
});

describe("more models than fit", () => {
  it("are read where Codex has no numbers any more", () => {
    const list = readList(screens["codex /model at its end"], "codex")!;
    expect(list.items.map((i) => i.label)).toEqual(["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Sol", "GPT-5.6 Terra", "GPT-5.6 Luna", "GPT-5.5"]);
    expect([list.items[list.current].label, list.items[1].note, list.above, list.below]).toEqual(["GPT-5.5", "Previous generation model for complex coding and professional work.", true, false]);
  });
  it("are not taken while Codex is still drawing them", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `GPT-${i + 1}`);
    let at = 0, top = 0, wasTop = 0, reads = 0, all = 0;
    const read = () => {
      const seen = names.slice(top, top + 8);
      // The first look after a key finds a row as it was before.
      if (reads++ === 0 && wasTop > top) seen[7] = names[wasTop + 7];
      // At the start it stays half drawn: one name is there twice, and those below are one row too low.
      if (all++ < 4) seen.splice(4, 4, names[3], names[4], names[5], names[6]);
      const rows = seen.map((n, i) => `${top + i === at ? "›" : " "} ${top + i < 9 ? `${top + i + 1}.` : "   "} ${n}   A model.`);
      return readList(["  Select Model and Effort", "", top > 0 ? "↑" : "", ...rows, top < 4 ? "↓" : "", "", "  enter select · esc back"].join("\n"), "codex");
    };
    const press = async (key: string, times = 1) => {
      at = Math.max(0, Math.min(11, at + (key === "down" ? times : -times)));
      wasTop = top;
      top = Math.max(at - 7, Math.min(top, at));
      reads = 0;
    };
    const whole = await readWhole({ read, press } as never, () => false, async () => {});
    expect(whole?.items.map((i) => i.label)).toEqual(names);
  });
  it("have their own title where Codex says nothing about permissions", () => {
    const list = readList(screens["codex /model without permissions"], "codex")!;
    expect([list.title, list.about, list.items.length, list.below]).toEqual(["Select Model and Effort", "", 8, true]);
  });
  it("are known to go on in Claude Code", () => {
    const list = readList(screens["claude /model of ten"], "claude")!;
    expect([list.items.length, list.items[1].label, list.above, list.below]).toEqual([9, "Fable", false, true]);
  });
});

// Logged in, as the user saw it on 2027-01-01 (Claude Code 2.1.358).
describe("the older models of Claude Code", () => {
  const first = ["Default (recommended)", "Opus 5.6", "Sonnet 5.6", "Fable 5.2", "Haiku 5.5"];
  const older = ["Opus 5.5", "Sonnet 5.5", "Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6"];
  /** What the keys at the bottom say on that line is not known, so it must not matter. */
  const screen = (at: number, open: boolean, keys = "enter to show") => {
    const rows = [...first, null, ...(open ? older : [])];
    const row = (n: string | null, i: number) =>
      `${i === at ? "  ❯" : "   "} ${n === null ? `${open ? "▾" : "▸"}   More models` : `${`${i > 5 ? i : i + 1}.`.padEnd(4)}${(n + (n === "Opus 5.6" ? " ✔" : "")).padEnd(23)}For complex work and everyday tasks`}`;
    return ["▔".repeat(85), "  Select model", "  Your pick is the default for new sessions. For other models, use --model.", "", ...rows.map(row), "", `  ↑/↓ to navigate · ${rows[at] === null ? keys : "s to use this session only · enter to save"} · esc to cancel`].join("\n");
  };
  const terminal = () => {
    let at = 1, open = false;
    return {
      read: () => readList(screen(at, open), "claude"),
      press: async (key: ListKey, times = 1) => {
        if (key === "enter" && at === 5) open = !open;
        else at += key === "down" ? times : -times;
      },
    };
  };
  it("are behind a line that is no model", () => {
    const list = readList(screen(1, false), "claude")!;
    expect(list.items.map((i) => i.label)).toEqual([...first, "▸ More models"]);
    expect(list.items.map(foldOf)).toEqual([null, null, null, null, null, "closed"]);
    expect(list.items[list.current]).toMatchObject({ label: "Opus 5.6", used: true });
  });
  it.each(["enter to show", "enter to hide", "enter to save"])("can be unfolded where it says %s", (keys) => {
    for (const open of [true, false]) expect(readList(screen(5, open, keys), "claude")).toMatchObject({ kind: "list", current: 5, keys: { enter: true } });
  });
  it("are shown and hidden, and the mark goes back to the model in use", async () => {
    const t = terminal(), none = async () => {};
    for (const count of [16, 6]) {
      expect(await markItem(t.read()!, 5, t, none)).toBe(true);
      expect(await toggleFold(t, none)).toBe(true);
      expect(t.read()!.items.length).toBe(count);
      expect(t.read()!.current).toBe(1);
    }
    expect(await toggleFold(t, none), "only on that line").toBe(false);
  });
  it("are remembered folded, unless one of them is in use", () => {
    const list = readList(screen(1, true), "claude")!;
    expect(folded(list).items.map((i) => i.label)).toEqual([...first, "▸ More models"]);
    const own = { ...list, current: 14, items: list.items.map((i, n) => ({ ...i, used: n === 14 })) };
    expect(folded(own)).toBe(own);
  });
});
