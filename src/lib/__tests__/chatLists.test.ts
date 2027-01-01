import { describe, expect, it } from "vitest";
import { isForChat, opensInChat } from "../chatLists";
import { readList } from "../cliList";
import type { ReplyCli } from "../terminalText";
import screens from "./screens/lists.json";

const read = (name: string) => readList((screens as Record<string, string>)[name], name.split(" ")[0] as ReplyCli);
const HERE = /\/model|\/effort|\/resume|effort|models|roles|levels|trust|auto$|narrow start|long |short /;

describe("what is chosen in the chat", () => {
  it("is the model, how much it thinks and earlier conversations", () => {
    for (const c of ["/model", "/models", "/model opus", "/effort", "/effort high", "/resume", "/continue", "/remote-control"]) expect(opensInChat(c), c).toBe(true);
    for (const c of ["/config", "/switch", "/plugin", "/theme", "/memory", "/models-x", "/rename", "/login", "/remote", "!ls", ""]) expect(opensInChat(c), c).toBe(false);
  });
  for (const name of Object.keys(screens)) {
    const list = read(name);
    if (!list || list.kind === "other") continue;
    it(`${name}: ${HERE.test(name) ? "here" : "in the terminal"}, also when its command is not known`, () => {
      expect(isForChat(list, null)).toBe(HERE.test(name));
    });
  }
  it("goes by the command when that is known", () => {
    expect(isForChat(read("claude /model"), "/config")).toBe(false);
    expect(isForChat(read("copilot /resume"), "/resume")).toBe(true);
    // The questions before the start come whatever was typed.
    expect(isForChat(read("claude trust"), "/config")).toBe(true);
    expect(isForChat(null, "/model")).toBe(false);
  });
});
