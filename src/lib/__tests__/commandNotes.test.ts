import { describe, expect, it } from "vitest";
import { awayConversation, otherFolder, placed, remoteAddress, resultOf, resultText } from "../commandNotes";
import { commandAtEnter } from "../slashMenu";

describe("the result of a command", () => {
  const claude = (lines: string[]) => resultOf(lines, [], "claude", "/model");
  it("is what Claude Code writes below it", () => {
    expect(claude(["❯ /model", "  ⎿  Kept model as Opus", "", "───", "❯"])).toBe("Kept model as Opus");
    expect(claude(["❯ /model", "  ⎿  Old", "", "❯ /model", "  ⎿  Set model to Opus and saved as your", "     default", "", "───"])).toBe(
      "Set model to Opus and saved as your default"
    );
  });
  it("is not a page, nothing, or that of another command", () => {
    expect(claude(["❯ /model", "  ⎿  Context", "     a", "     b", "     c", ""])).toBeNull();
    expect(claude(["❯ /model", "  ⎿  (no content)"])).toBeNull();
    expect(claude(["❯ /clear", "  ⎿  Done"])).toBeNull();
    expect(claude(["❯ /model", "", "⏺ An answer"])).toBeNull();
  });
  it("is what Claude Code says without the command above it, as /remote-control does", () => {
    const foot = ["────", "❯", "────", "  ⏸ manual mode on"];
    const said = ["∷ /remote-control needs a Claude subscription. This session uses", "  ANTHROPIC_API_KEY instead."];
    const text = "/remote-control needs a Claude subscription. This session uses ANTHROPIC_API_KEY instead.";
    expect(resultOf([...said, ...foot], foot, "claude", "/remote-control")).toBe(text);
    // The same again is new too, and what was there before is not.
    expect(resultOf([...said, ...said, ...foot], [...said, ...foot], "claude", "/remote-control")).toBe(text);
    expect(resultOf([...said, ...foot], [...said, ...foot], "claude", "/clear")).toBeNull();
  });
  it("is that remote control is on, which has no mark, and its address", () => {
    const foot = ["────", "❯", "────"];
    const on = ["❯ /remote-control", "", "  /remote-control is active · Continue here, on your phone, or at", "  https://claude.ai/code/session_01H1", "  BmaM", ""];
    const result = resultOf([...on, ...foot], foot, "claude", "/remote-control");
    expect(remoteAddress(result)).toBe("https://claude.ai/code/session_01H1BmaM");
    expect(resultText("ko", { command: "/remote-control", result })).toMatch(/^원격 연결을 켰습니다/);
    // Pressed again it opens a menu. What stood there before is not said again.
    expect(resultOf([...on, "❯ /remote-control", "", ...foot], [...on, ...foot], "claude", "/remote-control")).toBeNull();
    expect(resultText("ko", { command: "/remote-control", result: resultOf([...on, "❯ /remote-control", "  ⎿  Remote Control disconnected.", ...foot], [...on, ...foot], "claude", "/remote-control") })).toBe("원격 연결을 끊었습니다.");
    expect(remoteAddress("/remote-control needs a Claude subscription.")).toBeNull();
  });
  it("is the new line of Codex, also when the same was there before", () => {
    const before = ["• An answer", "• Model changed to a"];
    expect(resultOf([...before, "• Model changed to b", "› Ask"], before, "codex", "/model")).toBe("Model changed to b");
    expect(resultOf([...before, "• Model changed to a"], before, "codex", "/model")).toBe("Model changed to a");
    expect(resultOf(before, before, "codex", "/model")).toBeNull();
  });
  it("is not what the agent writes while it works", () => {
    const working = "• Working (3s • esc to interrupt) · 1 background terminal running";
    expect(resultOf(["• Ran sleep", working], [], "codex", "/model", true)).toBeNull();
    expect(resultOf(["• Model changed to b", "• An answer", working], [], "codex", "/model", true)).toBe("Model changed to b");
    expect(resultOf([working], [], "codex", "/rename")).toBeNull();
    // Copilot 1.0.129 keeps it until then.
    const kept = resultOf([" ◉ x · 15s      ┃", "", "Queued (1)", " └ /model claude-opus-5.5", " ~/work [⎇ main]", "╻▄▄▄", "┃"], [], "copilot", "/model", true);
    expect(resultText("ko", { command: "/model", result: kept })).toBe("지금 하는 일이 끝나면 모델이 바뀝니다: claude-opus-5.5");
    const foot = [" π > ⬢ Fake > 🗑 ~/work > ⑂ main ▶─0.0%", "╰─"];
    expect(resultOf([" ANSWER", ...foot], foot, "omp", "/model", true)).toBeNull();
    expect(resultOf([" ANSWER", " Default model: a/b", ...foot], foot, "omp", "/model", true)).toBe("Default model: a/b");
  });
});

describe("the result in Copilot and omp", () => {
  it("is the first new line of Copilot, with what wraps", () => {
    const before = [" ● No Copilot instructions found", "  ❯ hello", " ANSWER", " ~/work [⎇ main]", "╻▄▄▄", "┃"];
    const after = (...lines: string[]) => [...before.slice(0, 3), ...lines, "", ...before.slice(3)];
    expect(resultOf(after(" ● Color mode set to: dim"), before, "copilot", "/theme")).toBe("Color mode set to: dim");
    expect(resultOf(after(" ● Started a fresh session.", "   Defaults: unchanged.", " ● MCP Servers reloaded: 0"), before, "copilot", "/clear")).toBe(
      "Started a fresh session. Defaults: unchanged."
    );
    expect(resultOf(after(" An answer"), before, "copilot", "/x")).toBeNull();
    expect(resultOf(before, before, "copilot", "/model")).toBeNull();
  });
  it("is the new line of omp above its box", () => {
    const foot = [" π > ⬢ Fake > 🗑 ~/work > ⑂ main ▶─0.0%", "╰─"];
    const before = [" hello", " ANSWER", " ⏱ 29ms · 3 tok", ...foot];
    const after = (...lines: string[]) => [...before.slice(0, 3), ...lines, " π > ⬢ Fake > 🗑 ~/work > ⑂ main ▶─5%", "╰─ next"];
    expect(resultOf(after(' Session renamed to "abc".', "                       abc"), before, "omp", "/rename abc")).toBe('Session renamed to "abc".');
    expect(resultOf(after(" Warning: Nothing to compact (session too small)"), before, "omp", "/compact")).toBe("Nothing to compact (session too small)");
    expect(resultOf(after("╭──╮", "│ page │", "╰──╯"), before, "omp", "/usage")).toBeNull();
    expect(resultOf(after(" a", " b", " c", " d"), before, "omp", "/x")).toBeNull();
    expect(resultOf(after(), before, "omp", "/model")).toBeNull();
  });
});

describe("its words", () => {
  const ko = (result: string | null, command = "/model") => resultText("ko", { command, result });
  it("are Korean where the meaning is certain", () => {
    expect(ko("Set model to Opus 5.6 (default) and saved as your default for new sessions")).toBe("모델을 바꿨습니다: Opus 5.6 (새 대화에도 적용)");
    expect(ko("Set model to Haiku 5.5")).toBe("모델을 바꿨습니다: Haiku 5.5");
    expect(ko("Model changed to gpt-6.3-astra low")).toBe("모델을 바꿨습니다: gpt-6.3-astra low");
    expect(ko("Kept model as Opus 5.6 (default)")).toBe("모델을 그대로 두었습니다: Opus 5.6");
    expect(ko(null)).toBe("목록을 닫았습니다");
  });
  it("are those of the CLI otherwise", () => {
    expect(ko("Something new")).toBe("Something new");
    expect(ko("Set model to X", "/other")).toBe("Set model to X");
    expect(resultText("en", { command: "/model", result: "Set model to X" })).toBe("Set model to X");
  });
});

describe("a command written in the terminal", () => {
  const rule = "─".repeat(40);
  const claude = (text: string, ...menu: string[]) => [...menu, rule, `❯ ${text}`, rule, "  ⏸ manual mode on"];
  it("is the one marked in the list, also when only its beginning was written", () => {
    const menu = ["    /model          Switch model", "  ❯ /memory         Edit memory", "    /mobile         Show a code"];
    expect(commandAtEnter(claude("/m", ...menu), "claude")).toBe("/memory");
    expect(commandAtEnter(["› /model  choose the model", "", "› /mo", "  m default · ~/app"], "codex")).toBe("/model");
    expect(commandAtEnter(["┃ ❯ /model", "┃   /model plan  Set it", "╻▄▄▄▄", "┃ /mo", "╹▀▀▀▀"], "copilot")).toBe("/model");
    expect(commandAtEnter([" π > ⬢ Fake > ~/app ──", "╰─ /mo", "❯ ⬢  model         Model: a", "  ⬢  modelpreset   Presets"], "omp")).toBe("/model");
  });
  it("is what is written when nothing is listed, or with arguments", () => {
    expect(commandAtEnter(claude("/model"), "claude")).toBe("/model");
    expect(commandAtEnter(claude("/model opus"), "claude")).toBe("/model opus");
    expect(commandAtEnter(["┃ ❯ /model", "╻▄▄▄▄", "┃ /model [plan|auto|<model-id>]", "╹▀▀▀▀"], "copilot")).toBe("/model");
  });
  it("is nothing for text, a path, or a list without a mark", () => {
    expect(commandAtEnter(claude("hello"), "claude")).toBeNull();
    expect(commandAtEnter(claude("/Users/me/a.txt"), "claude")).toBeNull();
    expect(commandAtEnter(claude("/m", "    /model          Switch model"), "claude")).toBeNull();
  });
  it("comes below the last turn before it", () => {
    const note = { command: "/model", after: null, typedAt: Date.parse("2026-01-01T00:00:05Z"), open: false, result: null };
    const turns = ["2026-01-01T00:00:01Z", "2026-01-01T00:00:09Z"].map((at) => ({ at }));
    expect(placed([note], turns)[0].after).toBe(turns[0].at);
    expect(placed([note], turns.slice(1))[0].after).toBeNull();
  });
});

describe("a conversation of another folder", () => {
  it("tells the command that opens it in Claude Code", () => {
    const screen = ["❯ /resume", "  ⎿  This session is from a different directory.", "", "     To resume, run:", "       cd /tmp/a", "       && claude --resume 17b3046e", "", "     (Command copied to clipboard)", "", "────────", "❯ "];
    const result = resultOf(screen, [], "claude", "/resume");
    expect(result).toBe("This session is from a different directory. To resume, run: cd /tmp/a && claude --resume 17b3046e");
    expect(resultText("ko", { command: "/resume", result })).toMatch(/: cd \/tmp\/a && claude --resume 17b3046e$/);
  });
  it("says that the chat does not show it in omp", () => {
    const screen = [" faraway", " ANSWER", " Resumed session in /tmp", " π > ⬢ Fake > 🗑 /tmp ▶─0.0%─"];
    const result = resultOf(screen, [], "omp", "/resume");
    expect(resultText("ko", { command: "/resume", result })).toMatch(/^다른 폴더의 대화를 열었습니다/);
  });
  it("can be brought here when Claude Code names it in full", () => {
    const says = (id: string) => `This session is from a different directory. To resume, run: cd /tmp/a && claude --resume ${id}`;
    const id = "17b3046e-8eb7-4c0a-9e8d-0d9a1c4f2b11";
    expect(awayConversation(says(id))).toBe(id);
    expect(resultText("ko", { command: "/resume", result: says(id) })).toMatch(/가져올 수 있습니다/);
    for (const other of ["17b3046e", "x; rm -rf /", ""]) expect(awayConversation(says(other))).toBeNull();
    expect(awayConversation(null)).toBeNull();
  });
  it("tells the folder that Codex names, also a long one", () => {
    const ask = (dir: string) => `› hi\n\n  Working directory · resume\n\n  Session = latest cwd recorded in the resumed session\n\n› 1. Use session directory (${dir})\n  2. Use current directory (/b)\n`;
    expect(otherFolder(ask("/work/my shop"))).toBe("/work/my shop");
    expect(otherFolder(ask("/private/tmp/a/\n     home/work"))).toBe("/private/tmp/a/home/work");
    expect(otherFolder("› hi\n\n• Hello")).toBeNull();
  });
});

it("does not take an old line of Copilot for a result when its scroll bar appears", () => {
  const box = ["╻▄▄▄▄▄▄", "┃", "╹▀▀▀▀▀▀"];
  const old = " ● No Copilot instructions found for this repository.";
  const bar = (l: string) => `${l.padEnd(80)}┃`;
  const page = [" ● Allowed directories", "   /a", "   /b", "   /c"].map(bar);
  expect(resultOf([bar(old), ...page, ...box], [old, ...box], "copilot", "/list-dirs")).toBeNull();
  expect(resultOf([bar(old), bar(" ● Added /a"), ...box], [old, ...box], "copilot", "/add-dir /a")).toBe("Added /a");
  expect(resultOf([bar(old), bar(" ● Allowed directories for file access:"), bar(""), bar("   1. /a"), ...box], [old, ...box], "copilot", "/list-dirs")).toBeNull();
});

it("does not take the news of omp about an update for a result", () => {
  const box = [" π > ◔ Sonnet 5.6 > app > ⑂ main ▶─2%─", "╰─"];
  const news = ["─".repeat(40), " Update Available", " New version 19.9.0 is available. Run: omp update", "─".repeat(40), ""];
  expect(resultOf([...news, ...box], box, "omp", "/model")).toBeNull();
  expect(resultOf([...news, " Default model: anthropic/claude-sonnet-5-6", "", ...box], box, "omp", "/model")).toBe("Default model: anthropic/claude-sonnet-5-6");
});

// Behind the page of a command the terminal shows lines again that it did not show before it.
it("does not take the last answer for the result of a command", () => {
  const box = [" π > ⬢ Fake > ~/work", "╰─"];
  const answer = "Done with **all** of it.\n\nThe second line is so long that the terminal has to break it";
  const again = [" Done with all of it.", "", " The second line is so long", " that the terminal has to break it", "", ...box];
  expect(resultOf(again, box, "omp", "/model", false, answer)).toBeNull();
  expect(resultOf([...again.slice(0, 5), " Default model: a/b", "", ...box], box, "omp", "/model", false, answer)).toBe("Default model: a/b");
  expect(resultOf(["• Done with all of it.", "• Model changed to b", "› Ask"], [], "codex", "/model", false, answer)).toBe("Model changed to b");
  expect(resultOf([" ● Done with all of it.", "", "╻▄▄▄"], [], "copilot", "/theme", false, answer)).toBeNull();
  // Short words of a result can be in an answer as well.
  expect(resultOf([" Done", "", ...box], box, "omp", "/x", false, answer)).toBe("Done");
});
