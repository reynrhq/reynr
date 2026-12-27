import { describe, expect, test, it } from "vitest";
import { markItem, moreItems, readList, setScale, takeItem, trustedFolder, writeField, type CliList, type ListKey } from "../cliList";
import { readQuestion } from "../cliQuestion";
import { usesTab } from "../screenKeys";
import { listIsOpen, type ReplyCli } from "../terminalText";
import questions from "./screens/questions.json";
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
  test("shows more only while there is more", async () => {
    const t = terminal(read("codex /model")!);
    t.list.below = false;
    expect(await moreItems(t.read(), "down", t, soon)).toBe(true);
    expect(t.pressed.every((k) => k === "down")).toBe(true);
    expect(t.pressed).toHaveLength(7);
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
