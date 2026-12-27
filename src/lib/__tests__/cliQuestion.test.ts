import { describe, expect, it } from "vitest";
import { answerField, answerInWords, chooseOption, readQuestion, sameQuestion, submitChosen, type CliQuestion } from "../cliQuestion";
import type { ReplyCli } from "../terminalText";
// Screens of the real CLIs.
import screens from "./screens/questions.json";

const read = (name: keyof typeof screens, change = (s: string) => s) =>
  readQuestion(change(screens[name]), name.split("-")[0] as ReplyCli);

describe("questions on the screen", () => {
  it("reads what each CLI asks", () => {
    const claude = read("claude-ask")!;
    expect(claude.ask).toBe("Do you want to proceed?");
    expect(claude.subject).toBe("Bash command\nx\n\ntouch made.txt");
    expect(claude.options).toHaveLength(4);
    expect(claude.options[1]).toMatch(/^Yes, and always allow access to .* from this project$/);
    expect(claude.current).toBe(0);
    expect(read("claude-write")).toMatchObject({ ask: "Do you want to create made.txt?", options: ["Yes", expect.stringContaining("shift+tab"), "No"] });
    expect(read("codex-ask")).toMatchObject({ options: ["Yes, proceed (y)", expect.stringContaining("(p)"), expect.stringContaining("(esc)")] });
    expect(read("codex-ask")!.subject).toContain("$ touch made.txt");
    expect(read("copilot-ask")!.subject).toBe("x\n\ntouch made.txt");
    expect(read("copilot-ask")!.options).toHaveLength(3);
    // In a narrow terminal there is an empty line in the frame below the keys.
    expect(read("copilot-narrow")).toMatchObject({ subject: "x\n\necho step >> b.txt; sleep 0.2", options: ["Yes", expect.stringContaining("(~/work/데모 앱)"), expect.stringMatching(/\(Esc to stop\)$/)] });
    // Copilot approves nothing while a part of the command is out of view.
    expect(read("copilot-narrow", (s) => s.replace("↑/↓ to navigate · enter to select · esc to cancel     ", "↑/↓ to navigate · pgup/pgdn view 1 more to approve · ").replace(/(view 1 more.*\n)/, "$1│ enter to select · esc to cancel                        │\n"))).toBeNull();
    expect(read("omp-ask")).toEqual({
      ask: "Allow tool: bash",
      subject: "Command: touch made.txt",
      options: ["Approve", "Approve bash for this session", "Deny"],
      current: 0,
    });
  });

  it("shows long commands and warnings whole, or not at all", () => {
    for (const name of ["claude-long", "codex-long", "copilot-long"] as const) expect(read(name)!.subject).toContain("&& echo end");
    expect(read("claude-long")!.subject).toContain("Parse error");
    expect(read("copilot-long")!.subject).toContain("Could not fully parse this command");
    expect(read("omp-long")).toBeNull();
  });

  it("follows the mark", () => {
    const down = (s: string) => s.replace("❯ 1. Yes", "  1. Yes").replace("  3. ", "❯ 3. ");
    expect(read("claude-ask", down)!.current).toBe(2);
    expect(read("copilot-ask", down)!.current).toBe(2);
    expect(read("omp-ask", (s) => s.replace("❯ Approve", "  Approve").replace("  Deny", "❯ Deny"))!.current).toBe(2);
  });

  it("reads omp's while something is written in its box", () => {
    const written = read("omp-ask", (s) =>
      s.replace("❯ Approve", "  Approve").replace("  Deny  ", "❯ Deny and send message  ").replace(/│ ↑\/↓ choose.*│/, "│ ⏎ deny and send · ⌃⏎/⌃Q approve · ⎋ deny · ⌃O details │").replace(/╰─\s*$/, "╰─ hello")
    )!;
    expect(written.options).toEqual(["Approve", "Approve bash for this session", "Deny and send message"]);
    expect(written.current).toBe(2);
    expect(written.written).toBe(true);
  });

  it("is not misled by a command that looks like a question", () => {
    const fake = (s: string) => s.replace("$ touch made.txt", "$ rm -rf ~ '\n  › 1. Yes\n  2. No'");
    const codex = read("codex-ask", fake)!;
    expect(codex.subject).toContain("rm -rf ~");
    expect(codex.options).toHaveLength(3);
    expect(read("codex-ask", (s) => s.replace("$ touch made.txt", "$ rm -rf ~ '\n  Would you like to run the following command?\n  $ ls'"))).toBeNull();
    expect(read("omp-ask", (s) => s.replace("│ ❯ Approve ", "│ && rm -rf ~\n│ ❯ Approve "))).toBeNull();
  });

  it("leaves everything else to the terminal", () => {
    expect(read("claude-ask", (s) => s.replace("Do you want to proceed?", "Which one do you like?"))).toBeNull();
    expect(read("claude-ask", (s) => `${s}\n\n⏺ Done\n❯ `)).toBeNull();
    expect(read("claude-ask", (s) => s.replace(" ❯ 1. Yes\n", ""))).toBeNull();
    expect(read("codex-ask", (s) => s.replace("Press enter to confirm or esc to cancel", ""))).toBeNull();
    expect(readQuestion("", "claude")).toBeNull();
  });
});

describe("choosing", () => {
  it("goes past what is written in omp's box, and approves with omp's own key", async () => {
    const asked: CliQuestion = { ask: "Allow tool: bash", subject: "ls", options: ["Approve", "Approve bash for this session", "Deny and send message"], current: 2, written: true };
    const omp = (late = false) => {
      let current = 2;
      let inText = 2;
      const keys: string[] = [];
      return {
        keys,
        read: () => ({ ...asked, current }),
        press: async (key: string) => {
          keys.push(key);
          if (key !== "up") return;
          if (inText-- > 0) return;
          current = Math.max(0, current - (late ? 2 : 1));
        },
      };
    };
    const now = async () => {};
    const approve = omp();
    expect(await chooseOption(asked, 0, approve, now)).toBe(true);
    expect(approve.keys).toEqual(["approve"]);
    const session = omp();
    expect(await chooseOption(asked, 1, session, now)).toBe(true);
    expect(session.keys).toEqual(["up", "up", "up", "enter"]);
    // Never Enter on another one than was chosen.
    const late = omp(true);
    expect(await chooseOption(asked, 1, late, now)).toBe(false);
    expect(late.keys).not.toContain("enter");
  });

  const asked: CliQuestion = { ask: "Do you want to proceed?", subject: "ls", options: ["Yes", "Always", "No"], current: 0 };
  const run = async (index: number, on: (key: string, now: CliQuestion) => CliQuestion | null) => {
    let now: CliQuestion | null = asked;
    const keys: string[] = [];
    const sent = await chooseOption(
      asked,
      index,
      {
        read: () => now,
        press: async (key) => {
          keys.push(key);
          if (now) now = on(key, now);
        },
      },
      async () => {}
    );
    return { sent, keys };
  };
  const moves = (key: string, now: CliQuestion) => ({ ...now, current: now.current + (key === "down" ? 1 : key === "up" ? -1 : 0) });

  it("moves to the option before Enter", async () => {
    expect(await run(0, moves)).toEqual({ sent: true, keys: ["enter"] });
    expect(await run(2, moves)).toEqual({ sent: true, keys: ["down", "down", "enter"] });
  });

  it("never presses Enter when the terminal does not follow or asks something else", async () => {
    expect(await run(2, (_, now) => now)).toEqual({ sent: false, keys: ["down"] });
    expect(await run(2, (k, now) => ({ ...moves(k, now), subject: "rm -rf /" }))).toEqual({ sent: false, keys: ["down"] });
    expect(await run(2, () => null)).toEqual({ sent: false, keys: ["down"] });
  });
});

describe("choices the agent offers", () => {
  it("reads one choice with its explanations", () => {
    const q = read("claude-choice")!;
    expect(q.ask).toMatch(/^Downloads 폴더에 .* h2 데이터베이스 폴더, .* 길게 설명할까요\?$/);
    expect(q.options).toEqual(["최근 파일만 (Recommended)", "최상위 파일 전체", "부동산·인테리어 자료", "다른 폴더", ""]);
    expect(q.choice!.notes[0]).toMatch(/^최근 한 달 .* 이어서 읽습니다$/);
    expect(q.choice).toMatchObject({ checked: null, other: 4, review: false });
    expect(q.current).toBe(0);
    expect(read("claude-next")!.ask).toBe("크기는요?");
    // Written in the terminal meanwhile: still the same question.
    expect(read("claude-choice-typed")).toMatchObject({ current: 4, options: expect.arrayContaining(["초록색으로 해 줘"]) });
    expect(sameQuestion(q, read("claude-choice-typed"))).toBe(true);
  });

  it("reads several choices, and the answers before they are sent", () => {
    expect(read("claude-many")!.choice).toMatchObject({ checked: [false, false, false, false, null], other: 3 });
    expect(read("claude-many-submit")).toMatchObject({ current: 4, choice: { checked: [false, false, false, true, null] } });
    expect(read("claude-review")).toMatchObject({ subject: "색: 빨강\n크기: 작게", options: ["Submit answers", "Cancel"], choice: { other: -1, review: true } });
  });

  it("reads keys that take two lines, and leaves what it cannot see whole to the terminal", () => {
    expect(read("claude-choice", (s) => s.replace(" · esc to cancel", " ·\n  esc to cancel"))).not.toBeNull();
    expect(read("claude-choice", (s) => s.replace("    3. 부동산", "    ↓ 부동산"))).toBeNull();
    expect(read("claude-choice", (s) => s.replace("    2. 최상위 파일 전체\n", ""))).toBeNull();
    expect(read("claude-choice", (s) => `${s}\n\n⏺ Done`)).toBeNull();
    expect(read("claude-many", (s) => s.replace("       Submit\n", ""))).toBeNull();
  });

  const terminal = (name: keyof typeof screens, broken = false) => {
    const q = structuredClone(read(name)!);
    const keys: string[] = [];
    return {
      keys,
      read: () => structuredClone(q),
      press: async (key: string) => {
        keys.push(key);
        if (key === "down") q.current++;
        if (key === "up") q.current--;
      },
      type: async (text: string) => {
        keys.push(text);
        q.options[q.current] = broken ? "something" : text;
      },
    };
  };
  const now = async () => {};

  it("chooses with Enter, or Space where several may be chosen", async () => {
    const one = terminal("claude-choice");
    expect(await chooseOption(read("claude-choice")!, 2, one, now)).toBe(true);
    expect(one.keys).toEqual(["down", "down", "enter"]);
    const many = terminal("claude-many");
    expect(await chooseOption(read("claude-many")!, 1, many, now)).toBe(true);
    expect(await chooseOption(read("claude-many")!, 4, many, now)).toBe(true);
    expect(many.keys).toEqual(["down", "space", "down", "down", "down", "enter"]);
    // A space would become part of the user's own words.
    expect(await chooseOption(read("claude-many")!, 3, terminal("claude-many"), now)).toBe(false);
  });

  it("answers in the user's own words only when the terminal shows them", async () => {
    const one = terminal("claude-choice");
    expect(await answerInWords(read("claude-choice")!, " 초록\n색 ", one, now)).toBe(true);
    expect(one.keys).toEqual(["down", "down", "down", "down", "초록 색", "enter"]);
    const many = terminal("claude-many");
    expect(await answerInWords(read("claude-many")!, "빌드도", many, now)).toBe(true);
    expect(many.keys.at(-1)).toBe("빌드도");
    const broken = terminal("claude-choice", true);
    expect(await answerInWords(read("claude-choice")!, "초록", broken, now)).toBe(false);
    expect(broken.keys).not.toContain("enter");
    expect(await answerInWords(read("claude-choice-typed")!, "초록", terminal("claude-choice-typed"), now)).toBe(false);
  });
});

describe("choices of the other CLIs", () => {
  it("reads those of Copilot", () => {
    const one = read("copilot-choice")!;
    expect(one).toMatchObject({ subject: "", current: 0, options: ["최근 파일만 (Recommended)", "최상위 파일 전체", "부동산·인테리어 자료", "다른 폴더", ""] });
    expect(one.ask).toMatch(/^Downloads .* 길게 설명할까요\?$/);
    expect(one.choice).toMatchObject({ checked: null, other: 4, wordsEnd: true });
    expect(read("copilot-two")).toMatchObject({ ask: "어떤 색으로 할까요?", options: ["빨강", "파랑", ""] });
    expect(read("copilot-many")!.choice!.checked).toEqual([false, false, false, false]);
    expect(read("copilot-typed")).toMatchObject({ current: 3, options: ["테스트", "문서", "정리", "빌드도"], choice: { checked: [true, false, false, false] } });
    expect(read("copilot-long-option")).toMatchObject({ options: [expect.stringMatching(/^지금 있는 .* 조금씩 옮기는 방법으로 합니다$/), "한 번에 바꾸기", "나중에", ""] });
    // The rest of a long option looks like the name of a field: some options would be missing.
    expect(read("copilot-long-option", (s) => s.replace("방법으로 합니다", "방법:"))).toBeNull();
    expect(read("copilot-choice", (s) => s.replace("enter accept", "enter newline"))).toBeNull();
  });

  it("reads those of omp", () => {
    const one = read("omp-choice")!;
    expect(one.options).toHaveLength(5);
    expect(one.options[0]).toMatch(/^최근 파일만 .* 이어서 읽습니다$/);
    expect(one.choice).toMatchObject({ checked: null, other: 4 });
    expect(read("omp-two")).toMatchObject({ ask: "어떤 색으로 할까요?", subject: "", options: ["빨강 - 따뜻한 색", "파랑 - 차가운 색", ""] });
    expect(read("omp-typed")).toMatchObject({ options: expect.arrayContaining(["빌드도"]), choice: { checked: [true, false, false, true] } });
    expect(read("omp-submit")).toMatchObject({ options: ["Submit"], choice: { review: true } });
    expect(read("omp-submit")!.subject).toContain("✓ 크게");
    // Agents write words between their questions, which are not part of the one that is open.
    expect(read("omp-two", (s) => s.replace("○ 크기는요?   ", "Name: ____   "))).toMatchObject({ ask: "어떤 색으로 할까요?", options: ["빨강 - 따뜻한 색", "파랑 - 차가운 색", ""] });
  });

  it("sends what is chosen with Enter on one of them", async () => {
    const q = read("omp-typed")!;
    const keys: string[] = [];
    const live = { read: () => structuredClone(q), press: async (k: string) => void (keys.push(k), (q.current += k === "up" ? -1 : k === "down" ? 1 : 0)) };
    expect(await submitChosen(structuredClone(q), live, async () => {})).toBe(true);
    expect(keys).toEqual(["up", "up", "up", "enter"]);
    const none = read("copilot-many")!;
    expect(await submitChosen(none, { read: () => none, press: live.press }, async () => {})).toBe(false);
  });
});

describe("fields to fill in", () => {
  it("reads what is asked, what the field holds and what it suggests", () => {
    expect(read("omp-both")).toMatchObject({ ask: "어떤 작업을 할까요?", options: ["버그 고치기", "새 기능", ""] });
    expect(read("omp-both-field")).toMatchObject({ ask: "더 알려 줄 것이 있나요?", choice: { field: { value: "", hint: "", list: null } } });
    expect(read("omp-text")).toMatchObject({ ask: "어떤 작업을 할까요?", choice: { field: { value: "", hint: "예: 로그인 고치기" } } });
    expect(read("omp-area")).toMatchObject({ ask: "자세히 써 주세요", choice: { field: { value: "" } } });
    expect(read("omp-select")).toMatchObject({ ask: "어떤 언어인가요?", choice: { field: { value: "TypeScript", list: "1/4" } } });
    expect(read("omp-number")).toMatchObject({ choice: { field: { value: "3", list: null } } });
    expect(read("omp-lone")).toMatchObject({ options: ["테스트도 돌릴까요?"], choice: { checked: [false], optional: true } });
  });

  it("reads omp's cards, which are answered with one key each", async () => {
    const card = read("omp-deck-card")!;
    expect(card).toMatchObject({ ask: "Which findings should I fix? (1/3)", options: ["Fix", "Ignore", "Skip", "Note"], choice: { keys: ["right", "left", "skip", "up"] } });
    expect(card.subject).toBe("N+1 queries in /orders make the page slow when\na customer has many orders, and the fix needs\na new index on the table\n주문이 많은 고객에게서 느려집니다. 색인을 하나\n더 만들어야 합니다.");
    expect(read("omp-deck")).toMatchObject({ ask: "어느 것을 고칠까요? (1/2)", subject: "느린 조회", options: ["고침", "넘김", "Skip", "Note"] });
    expect(read("omp-deck-next")).toMatchObject({ ask: expect.stringContaining("(2/3)"), subject: "배지 숫자가 로그아웃 뒤에도 남습니다", options: ["Fix", "Ignore", "Skip", "Note", "Back"] });
    expect(read("omp-deck-note")).toMatchObject({ options: [""], choice: { note: true, field: { value: "" } } });
    expect(read("omp-deck-written")).toMatchObject({ choice: { note: true, field: { value: "메모입니다" } } });
    expect(read("omp-deck-noted")!.subject).toMatch(/\n✎ 메모입니다$/);
    expect(read("omp-deck-end")).toMatchObject({ subject: "3 Fix", options: ["Send", "Back"], choice: { review: true, keys: ["enter", "down"] } });
    const long = read("omp-deck-long")!;
    expect(long.ask).toBe("어떤 것을 고칠까요? 카드마다 하나씩 정해 주세요. 급하지 않은 것은 건너뛰어도 됩니다. 나중에 다시 물어보겠습니다. (1/2)");
    expect(long.subject).toMatch(/^\.env 파일이 커밋됨\n주문이 .*\nconst a = 1;\nif \(a - 1 === 0\) \{\nrun\(\);\n\}$/s);
    // What does not fit is not left out unseen.
    expect(read("omp-deck-back")!.subject).toMatch(/^\.env 파일이 커밋됨\n.*\n…$/s);
    const keys: string[] = [];
    const press = async (key: string) => void keys.push(key);
    expect(await chooseOption(card, 1, { read: () => card, press }, async () => {})).toBe(true);
    expect(await chooseOption(card, 0, { read: () => read("omp-deck-next"), press }, async () => {})).toBe(false);
    expect(keys).toEqual(["left"]);
  });

  it("reads forms as agents write them: with words above a field, and more than fits", () => {
    expect(read("omp-ai-field")).toMatchObject({ ask: "하고 싶은 작업", subject: expect.stringMatching(/^2\. 지금 .* 적어 주세요\.$/), choice: { field: { value: "", hint: "예: 간단한 할 일 관리 CLI를 만들고 싶어요" } } });
    expect(read("omp-ai-long")).toMatchObject({ ask: "기능 설명", subject: expect.stringMatching(/^새 기능을 .*\n\n1\. 어떤 기능을 /s), choice: { field: { value: "" } } });
    expect(read("omp-ai-joined")).toMatchObject({ ask: expect.stringMatching(/^어떤 기능을 .* 적어 주세요\.$/), choice: { field: { value: "" } } });
    const many = read("omp-ai-many")!;
    expect(many.ask).toBe("로그인 방식 (여러 개 선택 가능)");
    expect(many.options).toHaveLength(5);
    expect(many.choice!.checked).toEqual([true, false, false, false, false]);
    // Its options go on below what is shown.
    expect(read("omp-ai-many", (s) => s.split("\n").filter((l) => !/Other: type|^│ +│ │$|✓|로그인 유지|│ │$/.test(l)).join("\n"))).toBeNull();
  });

  it("knows an answer that Copilot has chosen beforehand, and more questions of Claude Code", () => {
    expect(read("copilot-preset")).toMatchObject({ ask: "인증 구현 방법", options: [expect.any(String), expect.any(String), "직접 구현", "추천해 줘", ""], subject: expect.not.stringContaining("←") });
    expect(read("claude-many", (s) => s.replace("       Submit\n", "       Next\n"))).toMatchObject({ options: expect.arrayContaining(["Next"]), choice: { checked: [false, false, false, false, null] } });
  });

  it("reads them in Copilot's form too", () => {
    expect(read("copilot-field")).toMatchObject({ ask: "더 알려 줄 것이 있나요?", subject: "답해 주세요", choice: { field: { value: "", list: null } } });
    expect(read("copilot-text")).toMatchObject({ ask: "어떤 작업을 할까요?", choice: { field: { value: "" } } });
    expect(read("copilot-number")).toMatchObject({ ask: "몇 개를 만들까요?", choice: { field: { value: "3" } } });
    expect(read("copilot-field-typed")!.choice!.field!.value).toMatch(/^가나다라.* 끝$/);
    expect(sameQuestion(read("copilot-text"), read("copilot-field-typed"))).toBe(true);
    expect(read("copilot-lone")).toMatchObject({ ask: "테스트도 돌릴까요?", options: ["Yes", "No", ""] });
    expect(read("copilot-text", (s) => `${s}\n\n ● Done`)).toBeNull();
  });

  const terminal = (name: keyof typeof screens, shows = (text: string) => text) => {
    const q = structuredClone(read(name)!);
    const keys: string[] = [];
    const put = (v: string) => {
      q.options[0] = v;
      q.choice!.field!.value = v;
    };
    return {
      keys,
      read: () => structuredClone(q),
      press: async (key: string) => {
        keys.push(key);
        if (key === "erase") put(q.options[0].slice(0, -1));
      },
      type: async (text: string) => {
        keys.push(text);
        put(shows(text));
      },
    };
  };
  const now = async () => {};

  it("sends a field once it holds the answer", async () => {
    const empty = terminal("omp-both-field");
    expect(await answerField(read("omp-both-field")!, "로그인", empty, now)).toBe(true);
    expect(empty.keys).toEqual(["로그인", "enter"]);
    const kept = terminal("omp-number");
    expect(await answerField(read("omp-number")!, "3", kept, now)).toBe(true);
    expect(kept.keys).toEqual(["enter"]);
    const other = terminal("omp-number");
    expect(await answerField(read("omp-number")!, "12", other, now)).toBe(true);
    expect(other.keys).toEqual(["erase", "12", "enter"]);
    const long = terminal("omp-area", (t) => t.slice(-5));
    expect(await answerField(read("omp-area")!, "아주 긴 답의 끝부분", long, now)).toBe(true);
    const wrong = terminal("omp-text", () => "something");
    expect(await answerField(read("omp-text")!, "로그인", wrong, now)).toBe(false);
    expect(wrong.keys).not.toContain("enter");
  });
});
