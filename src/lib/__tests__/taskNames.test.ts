import { expect, it } from "vitest";
import { folderLabel, shortPath, taskLabel, taskName } from "../taskNames";

it("names a shell after the agent that runs in it", () => {
  expect(taskName("ko", { title: "일반 셸" })).toBe("일반 셸");
  expect(taskName("ko", { title: "Shell", command: "claude" })).toBe("Claude Code");
  expect(taskName("en", { title: "일반 셸", command: "codex" })).toBe("Codex CLI");
  expect(taskName("ko", { title: "일반 셸", command: "claude", name: "결제" })).toBe("결제");
  expect(taskName("ko", { title: "Claude", command: "claude" })).toBe("Claude Code");
  expect(taskName("ko", { title: "Claude", command: "codex" })).toBe("Claude");
  expect(taskName("ko", { title: "omp" })).toBe("일반 셸");
  expect(taskName("en", { title: "Claude Code" })).toBe("Shell");
  expect(taskName("ko", { title: "omp", name: "내 작업" })).toBe("내 작업");
  expect(taskName("ko", { title: "로그인 화면", command: "claude" })).toBe("로그인 화면");
});

it("a task without a project goes by its folder", () => {
  const shell = { projectId: "__kitdeck_quick_chat__", title: "일반 셸", cwd: "/Users/me/projects/shop" };
  const claude = { ...shell, title: "Claude Code", command: "claude" };
  for (const task of [shell, claude]) {
    expect(folderLabel("en", task)).toBe("shop");
    expect(folderLabel("en", { ...task, folder: "/Users/me/projects/docs" })).toBe("docs");
    expect(folderLabel("ko", { ...task, cwd: "/Users/me" })).toBe("홈 폴더");
    expect(folderLabel("en", { ...task, cwd: "C:\\Users\\me\\shop" })).toBe("shop");
    expect(folderLabel("en", { ...task, name: "Server" })).toBeNull();
    expect(folderLabel("en", { ...task, projectId: "p1" })).toBeNull();
  }
  expect(taskLabel("en", claude)).toBe("shop · Claude Code");
  expect(taskLabel("en", { ...claude, name: "Server" })).toBe("Server");
  expect(shortPath("/Users/me/projects/shop")).toBe("~/projects/shop");
  expect(shortPath("/opt/shop")).toBe("/opt/shop");
});

it("a task whose agent ended keeps its name as long as its chat is there", () => {
  expect(taskName("en", { title: "Claude Code", ended: { status: "done" } })).toBe("Claude Code");
  expect(taskName("en", { title: "Claude Code", ended: null })).toBe("Shell");
});
