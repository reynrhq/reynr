import type { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";

// Screens of Antigravity CLI 1.6.7, with the look of the text in braces where it matters.
import screens from "./screens/agy.json";

const keys = vi.hoisted(() => ({ sent: [] as string[], on: (_: string) => {} }));
// The real one loads the files that are tested here, and they would keep it.
vi.mock("../tauri", () => ({
  isMacOS: () => true,
  isWindows: () => false,
  isTauriRuntime: () => false,
  writeSession: async (_: string, data: string) => {
    keys.sent.push(data);
    keys.on(data);
  },
}));
import type { CliQuestion } from "../cliQuestion";
// Loaded after the stand-in above is in place: these files load each other.
const { answerInWords, chooseOption, readQuestion } = await import("../cliQuestion");
const { readSlashMenu, commandAtEnter } = await import("../slashMenu");
const { readList, sameList, levelOf } = await import("../cliList");
const { resultOf } = await import("../commandNotes");
const { cliState } = await import("../cliState");
const { messageWaits } = await import("../sendNow");
const { allWait } = await import("../waitingMessages");
const { boxHolds } = await import("../cliBox");
const { startScreen } = await import("../startScreen");
const { boxIsEmpty, boxText, listIsOpen, registerTerminal } = await import("../terminalText");
const { agyHandedBack, claudeBox, clearPutBack, onlyCommandRuns, stopAgent, saysStopped } = await import("../stopAgent");

type Text = { [K in keyof typeof screens]: (typeof screens)[K] extends string ? K : never }[keyof typeof screens];
const read = (name: Text, change = (s: string) => s) => readQuestion(change(screens[name]), "agy");
const plain = (lines: string[]) => lines.map((l) => l.replace(/\{[^}]*\}/g, "").trimEnd());

function draw(lines: string[]): Terminal {
  const rows = lines.map((line) => {
    let look = "";
    const cells: { text: string; look: string }[] = [];
    for (const part of line.split(/(\{[^}]*\})/)) {
      if (part.startsWith("{")) look = part.slice(1, -1);
      else for (const text of part) cells.push({ text, look });
    }
    return cells;
  });
  const active = {
    baseY: 0,
    length: rows.length,
    getLine: (y: number) =>
      rows[y] && {
        length: rows[y].length,
        translateToString: () => rows[y].map((c) => c.text).join("").trimEnd(),
        getCell: (x: number) => ({
          getChars: () => rows[y][x].text,
          isDim: () => rows[y][x].look === "dim",
          isInverse: () => rows[y][x].look === "inv",
          isFgPalette: () => /^p\d/.test(rows[y][x].look),
          isFgRGB: () => false,
          getFgColor: () => Number(rows[y][x].look.slice(1)),
        }),
      },
  };
  return { rows: rows.length, modes: {}, buffer: { active } } as unknown as Terminal;
}

let undo = () => {};
const put = (lines: string[]) => (undo(), (undo = registerTerminal("s", draw(lines))));
afterEach(() => {
  undo();
  keys.sent = [];
  keys.on = () => {};
});

describe.each(["boxes", "narrow"] as const)("the box of Antigravity (%s)", (width) => {
  const all = screens[width];
  it("is empty with its hint, and not with text", () => {
    const empty = (lines: string[]) => (put(lines), boxIsEmpty("s", "agy"));
    expect([empty(all.empty), empty(all.emptied), empty(all.typed), empty(all.narrow)]).toEqual([true, true, false, false]);
  });
  it("lists its commands", () => {
    const menu = (name: "list" | "down" | "narrow" | "nothing" | "empty", typed: string) => readSlashMenu(plain(all[name]), "agy", typed);
    expect(menu("list", "/")).toMatchObject({ more: 93 });
    expect(menu("list", "/")!.items.map((i) => i.name)).toEqual(["add-dir", "agents", "artifact", "btw", "changelog"]);
    expect(menu("down", "/")!.items.map((i) => i.name)).toEqual(["changelog", "clear", "config", "context", "copy"]);
    expect(menu("down", "/")!.more).toBe(89);
    expect(menu("narrow", "/mo")!.items[0].name).toBe("model");
    expect(menu("nothing", "/zzqq")).toBeNull();
    expect(menu("empty", "/")).toBeNull();
  });
});

describe("where Antigravity is", () => {
  const lines = (name: Text) => screens[name].split("\n");
  it("knows a list from work, which says how to cancel too", () => {
    expect((["working", "workingText", "queued", "handedBack", "stopped", "background"] as const).map((n) => listIsOpen(screens[n]))).toEqual(Array(6).fill(false));
    expect((["model", "ask", "edit", "choice", "writing"] as const).map((n) => listIsOpen(screens[n]))).toEqual(Array(5).fill(true));
  });
  it("finds its box, not what was asked before", () => {
    expect(boxText(lines("working"), "agy")?.text).toBe("");
    expect(boxText(lines("workingText"), "agy")?.text).toBe("half a line");
    for (const name of ["ask", "edit", "choice", "writing", "trust"] as const) expect(boxText(lines(name), "agy")).toBeNull();
  });
  it("asks about the folder first", () => {
    expect(startScreen(lines("trust"), "agy")).toBe("asks");
    expect(startScreen(plain(screens.boxes.empty), "agy")).toBe("ready");
  });
  it("knows when only a command in the background runs", () => {
    expect([onlyCommandRuns(screens.background, "agy"), onlyCommandRuns(screens.working, "agy"), onlyCommandRuns(screens.stopped, "agy")]).toEqual([true, false, false]);
  });
});

describe("lists and commands of Antigravity", () => {
  const lines = (name: Text) => screens[name].split("\n");
  it("reads the models and how much the marked one thinks", () => {
    const list = readList(screens.models, "agy")!;
    expect(list).toMatchObject({ kind: "list", title: "Select model", current: 0, adjust: "high", after: "Deeper reasoning for complex problems — slower but stronger", keys: { enter: true } });
    expect(list.items.map((i) => i.label)).toEqual(["Gemini 4 Neon", "Gemini 4 Carbon", "Gemini 4 Hydrogen", "Gemini 4 Argon", "Gemini 3.8 Flash", "Gemini 3.7 Flash", "Gemini 3.6 Flash", "Gemini 3.1 Pro"]);
    expect(list.items.map((i) => i.used)).toEqual([true, ...Array(7).fill(false)]);
    const next = readList(screens.modelsNext, "agy")!;
    expect([next.current, levelOf(next), sameList(list, next)]).toEqual([1, "medium", true]);
    expect(readList(screens.model, "agy")).toMatchObject({ current: 3, adjust: "low" });
  });
  it("reads the question about the folder", () => {
    expect(readList(screens.trust, "agy")).toMatchObject({ kind: "list", title: "Trust this folder?", about: "/work/agy-try", current: 0, items: [{ label: "Yes, I trust this folder" }, { label: "No, exit" }] });
  });
  it("takes its slash commands for no page", () => {
    for (const s of [screens.boxes.list, screens.boxes.narrow]) expect(listIsOpen(plain(s).join("\n"))).toBe(false);
  });
  it("says that it was stopped", () => {
    expect([saysStopped(screens.stopped), saysStopped(screens.working), saysStopped(screens.handedBack), saysStopped("")]).toEqual([true, false, true, false]);
  });
  it("reads its conversations, and that there are more", () => {
    expect(readList(screens.resume, "agy")).toMatchObject({ kind: "list", title: "Resume session", current: 0, above: false, below: false, items: [{ used: true }] });
    const many = readList(screens.resumeMany, "agy")!;
    expect([many.items.length, many.current, many.above, many.below]).toEqual([3, 2, false, false]);
    expect(many.items[1]).toMatchObject({ label: expect.stringContaining("HELPERS please"), note: "7m ago · 7 steps", used: false });
    expect(many.terminalOnly.map((t) => `${t.key} ${t.en}`.trim())).toEqual(["f2 rename", "f4 delete", "tab switch tab", "search"]);
    expect(readList(screens.models, "agy")!.terminalOnly.map((t) => t.en)).toEqual(["search"]);
    const part = readList(screens.resumePart, "agy")!;
    expect([part.items.length, part.current, part.above, part.below]).toEqual([2, 1, true, false]);
  });
  it("reads how much it may think", () => {
    const steps = ["low", "medium", "high", "xhigh"];
    expect(readList(screens.effort, "agy")).toMatchObject({ kind: "scale", about: "Balanced speed and reasoning quality for most tasks", scale: { steps, current: 1 } });
    expect(readList(screens.effortLow, "agy")).toMatchObject({ kind: "scale", scale: { steps, current: 0 }, keys: { enter: true } });
  });
  it("takes a page that is dismissed for open", () => {
    expect(listIsOpen("   No uncommitted changes\n←/→ switch view · esc dismiss\n            Gemini 4 Neon · high")).toBe(true);
    expect(listIsOpen("   Stop            When agent tries to exit\n   ↑/↓ navigate · enter select\n            Gemini 4 Neon · high")).toBe(true);
  });
  it("leaves its other pages to the terminal, and sees none where none is", () => {
    for (const name of ["config", "permissions"] as const) expect(readList(screens[name], "agy")).toMatchObject({ kind: "other", items: [] });
    for (const name of ["ask", "choice", "working", "modelSet", "waits"] as const) expect(readList(screens[name], "agy")).toBeNull();
    expect(startScreen(lines("setup"), "agy")).toBe("asks");
  });
  it("says what became of a command", () => {
    expect(resultOf(lines("modelSet"), [], "agy", "/model")).toBe("Model set to Gemini 4 Carbon (High) with a 512K context window");
    expect(resultOf(lines("modelLeft"), [], "agy", "/model")).toBeNull();
    expect(commandAtEnter(plain(screens.boxes.narrow), "agy")).toBe("/model");
  });
  it("knows its model and its mode", () => {
    expect(cliState(lines("modelSet"), "agy")).toEqual({ model: "Gemini 4 Carbon · high", mode: "default" });
    expect(cliState(lines("planMode"), "agy")).toEqual({ model: "Gemini 4 Neon · high", mode: "plan" });
    expect(cliState(lines("background"), "agy")).toEqual({ model: "Gemini Hydrogen · low", mode: "auto" });
    expect(cliState(lines("ask"), "agy").model).toBe("Gemini Hydrogen · low");
  });
  it("knows what waits, and what came back", () => {
    expect([messageWaits(screens.waits, "agy"), messageWaits(screens.working, "agy")]).toEqual([true, false]);
    expect(allWait(screens.waits, "agy", ["second waits", "third waits"])).toBe(true);
    expect(allWait(screens.waits, "agy", ["another"])).toBe(false);
    expect([boxHolds(screens.handedBack, "agy", "first extra\nsecond extra"), boxHolds(screens.handedBack, "agy", "first extra")]).toEqual([true, false]);
  });
});

describe("questions of Antigravity", () => {
  it("reads them in a narrow terminal, where the keys take two lines", () => {
    expect(read("askNarrow")).toMatchObject({
      ask: "Run this command?",
      subject: "Requesting permission for:\n   touch narrow.txt another-file.txt",
      options: ["Yes, run command", "Yes, and always allow in this conversation for commands that start with 'touch'", "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)", "No, cancel"],
      current: 0,
    });
    expect(listIsOpen(screens.askNarrow)).toBe(true);
    expect(read("askNarrow", (s) => s.replace("  ↑/↓ navigate · tab amend\n", ""))).toBeNull();
  });
  it("reads commands and changes whole", () => {
    expect(read("ask")).toMatchObject({ ask: "Run this command?", current: 0, subject: expect.stringContaining("curl -s -o page.html https://example.com") });
    expect(read("ask")!.options).toHaveLength(4);
    expect(read("ask")!.options[2]).toMatch(/^Yes, and always allow .*\(Persist to settings\.json\)$/);
    expect(read("askDown")!.current).toBe(1);
    expect(read("long")!.subject).toContain("echo twelve > long.txt");
    for (const name of ["edit", "editEsc"] as const)
      expect(read(name)).toMatchObject({ ask: "Accept this file edit?", options: ["Yes, accept this change", "No, reject this change"], subject: expect.stringContaining("+  value 20") });
  });
  it("reads choices", () => {
    expect(read("choice")).toMatchObject({ ask: "Which colour?", current: 0, options: ["Red", "Green", "Blue", ""], choice: { checked: null, other: 3, writing: false } });
    expect(read("many")).toMatchObject({ ask: "Which fruits?", choice: { checked: [true, false, false, null], other: -1, enterSends: true } });
    expect(read("manyFirst")!.choice!.checked).toEqual([true, false, false, null]);
    expect(read("longChoice")!.options[0]).toMatch(/^Red is a warm.*and designs\.$/);
    expect(read("writing")).toMatchObject({ current: 3, choice: { writing: true } });
    expect(read("written")!.options[3]).toBe("dark blue");
  });
  it("leaves the rest to the terminal", () => {
    for (const name of ["trust", "model", "working", "stopped", "queued", "background"] as const) expect(read(name)).toBeNull();
    // A command that draws a question of its own.
    const rule = "─".repeat(60);
    expect(read("ask", (s) => s.replace("   curl", `   rm -rf ~\nCommand\n${rule}\n   curl`))).toBeNull();
    expect(read("ask", (s) => s.replace("Run this command?", "Delete everything?"))).toBeNull();
    expect(read("ask", (s) => s.replace("> 1. Yes", "  1. Yes"))).toBeNull();
  });

  /** A terminal that does what Antigravity does with these keys. */
  const terminal = (start: CliQuestion) => {
    const pressed: string[] = [];
    let now = structuredClone(start);
    const t = {
      read: () => now,
      press: async (key: string) => {
        pressed.push(key);
        now = structuredClone(now);
        if (key === "down") now.current += 1;
        if (key === "up") now.current -= 1;
        if (key === "space") now.choice!.checked![now.current] = !now.choice!.checked![now.current];
        if (key === "enter" && now.choice?.writing === false && now.current === now.choice.other) now.choice.writing = true;
      },
      type: async (text: string) => {
        pressed.push(text);
        now = structuredClone(now);
        now.options[now.choice!.other] = text;
      },
    };
    return { t, pressed };
  };
  const soon = async () => {};
  it("opens the field before it writes there", async () => {
    const { t, pressed } = terminal(read("choice")!);
    expect(await answerInWords(read("choice")!, "dark blue", t, soon)).toBe(true);
    expect(pressed).toEqual(["down", "down", "down", "enter", "dark blue", "enter"]);
  });
  it("sends several choices with Enter, never from the field", async () => {
    const many = read("many")!;
    const a = terminal(many);
    expect(await chooseOption(many, 1, a.t, soon)).toBe(true);
    expect(a.pressed).toEqual(["down", "space"]);
    const last = { ...many, current: 3 };
    const b = terminal(last);
    expect(await chooseOption(last, 3, b.t, soon)).toBe(true);
    expect(b.pressed).toEqual(["up", "up", "up", "enter"]);
    const c = terminal(read("writing")!);
    expect(await chooseOption(read("writing")!, 0, c.t, soon)).toBe(false);
    expect(c.pressed).toEqual([]);
  });
});

describe("stopping Antigravity", () => {
  it("knows all it put back", () => {
    const box = claudeBox(screens.handedBack, ">");
    expect(box).toBe("firstextrasecondextra");
    expect(agyHandedBack(box, ["first extra", "second extra", "the story"])).toBe("first extra\nsecond extra");
    expect(agyHandedBack(box, ["first extra"])).toBeUndefined();
    expect(agyHandedBack("", ["", "x"])).toBeUndefined();
  });

  const box = (text: string[]) => {
    const rule = "─".repeat(60);
    return ["", rule, ...(text.length ? text : [""]).map((l, i) => `${i ? "  " : "{p12}> {}"}${l}`), rule, "? for shortcuts"];
  };
  /** Ctrl+U takes a line, and the key after it joins that with the one above. */
  const edits = (start: string[]) => {
    let text = start;
    return (data: string) => {
      if (data === "\x15\x7f") text = text.slice(0, -1);
      put(box(text));
    };
  };
  it("empties the box without Ctrl+C, which would end it", async () => {
    put(box(["one", "two"]));
    keys.on = edits(["one", "two"]);
    expect(await clearPutBack("s", "agy", ["one", "two"])).toBe("one\ntwo");
    expect(keys.sent).toEqual(["\x15\x7f", "\x15\x7f"]);
    expect(boxIsEmpty("s", "agy")).toBe(true);
  });
  it("leaves the user's own text, and sends only Esc", async () => {
    put(box(["mine"]));
    expect(await clearPutBack("s", "agy", ["one"])).toBeNull();
    expect(await stopAgent("s", "agy", ["one"])).toBeNull();
    expect(keys.sent).toEqual(["\x1b"]);
  });
  it("presses nothing when only a command or subagents go on", async () => {
    for (const more of ["1 task(s) · /tasks", "2 subagents · /agents"]) {
      put([...box([""]).slice(0, -1), `? for shortcuts       Gemini 4 Neon · high · ${more}`]);
      expect(await stopAgent("s", "agy", [])).toBeNull();
    }
    expect(keys.sent).toEqual([]);
  });
  it("presses nothing while it asks", async () => {
    put(screens.ask.split("\n"));
    expect(await stopAgent("s", "agy", ["one"])).toBeNull();
    expect(keys.sent).toEqual([]);
  });
});
