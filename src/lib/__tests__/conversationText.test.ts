import type { Terminal } from "@xterm/xterm";
import { expect, it } from "vitest";
import { conversationText, registerTerminal } from "../terminalText";

const see = (screen: string) => {
  const lines = screen.split("\n");
  const done = registerTerminal("s", { buffer: { active: { length: lines.length, getLine: (y: number) => ({ translateToString: () => lines[y] }) } } } as unknown as Terminal);
  const text = conversationText("s");
  done();
  return text;
};

it("does not recognise a conversation by the titles of a list", () => {
  // Codex 0.180.0, narrow and wide.
  const list = (end: string) => ` Resume a previous session\n Type to search\n  › 1s ago      ● 테스트\n    7s ago      ● hi\n────────\n${end}`;
  expect(see(list(" enter resume   ⌃a archive   esc exit   ⌃c exit   tab focus sort/filter   ←/→ change option\n ⌃o comfortable view   ⌃t transcript   ⌃e expand   ↑/↓ browse"))).toBe("");
  expect(see(list(" enter resume   ⌃a archive   esc exit   ⌃c exit\n ⌃o comfy   ⌃t preview   ⌃e exp   ↑/↓ browse   tab focus   ←/→ option"))).toBe("");
  const talk = "› 테스트\n\n• 네, 확인했습니다.\n\n› Ask Codex to do anything\n\n  m default · ~/work\n  ← for agents · ? for shortcuts";
  expect(see(talk)).toBe(talk);
});
