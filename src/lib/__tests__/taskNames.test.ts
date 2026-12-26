import { expect, it } from "vitest";
import { shellFolder, shortPath, taskName } from "../taskNames";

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

it("a shell without a project goes by its folder", () => {
  const shell = { projectId: "__kitdeck_quick_chat__", title: "Shell", cwd: "/Users/me/projects/shop" };
  expect(shellFolder(shell)).toBe("shop");
  expect(shellFolder({ ...shell, folder: "/Users/me/projects/docs" })).toBe("docs");
  expect(shellFolder({ ...shell, cwd: "/Users/me" })).toBe("~");
  expect(shellFolder({ ...shell, title: "일반 셸", cwd: "C:\\Users\\me\\shop" })).toBe("shop");
  expect(shellFolder({ ...shell, name: "Server" })).toBeNull();
  expect(shellFolder({ ...shell, command: "claude" })).toBeNull();
  expect(shellFolder({ ...shell, projectId: "p1" })).toBeNull();
  expect(shortPath("/Users/me/projects/shop")).toBe("~/projects/shop");
  expect(shortPath("/opt/shop")).toBe("/opt/shop");
});
