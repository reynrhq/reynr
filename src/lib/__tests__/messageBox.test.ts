import { expect, it } from "vitest";
import { wroteMore } from "../commandNotes";
import { earlierMessages } from "../earlierMessages";
import { bestFiles, mentionAt } from "../mention";
import { partsOfMessage, withPictures } from "../pictures";

it("finds the name that is written after an @", () => {
  expect(mentionAt("see @src/ca", 11)).toEqual({ start: 4, query: "src/ca" });
  expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
  expect(mentionAt("한글 @장바", 6)).toEqual({ start: 3, query: "장바" });
  for (const none of ["a@b.dev", "see @a ", "@a@b"]) expect(mentionAt(none, none.length)).toBeNull();
  expect(mentionAt("see @cart now", 7)).toEqual({ start: 4, query: "ca" });
});

it("puts the files that fit best first", () => {
  const file = (rel_path: string) => ({ rel_path, name: rel_path.split("/").pop()!, is_dir: false, size: 1 });
  const files = ["lib/discard.ts", "a/b/cart.ts", "cart.ts"].map(file);
  expect(bestFiles(files, "car").map((f) => f.rel_path)).toEqual(["cart.ts", "a/b/cart.ts", "lib/discard.ts"]);
  expect(bestFiles(files, "b/car").map((f) => f.rel_path)).toEqual(["a/b/cart.ts"]);
});

it("sends pictures by their path", () => {
  const picture = (path: string) => ({ path, url: "" });
  expect(withPictures("Like this ", [picture("/tmp/a.png"), picture("/tmp/b c.png")], false)).toBe('Like this /tmp/a.png "/tmp/b c.png"');
  expect(withPictures("", [picture("C:\\Users\\한글\\a.png")], true)).toBe('"C:\\Users\\한글\\a.png"');
  expect(withPictures("as it is ", [], false)).toBe("as it is ");
});

it("lists each earlier message once, the last first", () => {
  expect(earlierMessages(["a", "b ", "", "a"])).toEqual(["a", "b"]);
});

it("knows whether a command left anything on the screen", () => {
  const before = ["❯", "  manual mode on", "tokens 12"];
  expect(wroteMore(["❯ /vim", "❯", "  manual mode on", "tokens 13"], before, "/vim")).toBe(false);
  expect(wroteMore(["❯ /vim", "  ⎿ Editor mode set", "❯"], before, "/vim")).toBe(true);
});

it("shows a pasted picture without its path", () => {
  const path = "/var/folders/x/T/reynr-pasted/picture-e576a86c02c6.png";
  expect(partsOfMessage(`look ${path}`)).toEqual([{ text: "look ", picture: false }, { text: path, picture: true }]);
  const windows = "C:\\Users\\a b\\Temp\\reynr-pasted\\picture-e576a86c02c6.png";
  expect(partsOfMessage(windows.replace("a b", "ab")).map((p) => p.picture)).toEqual([true]);
  // One that was dropped is sent with its own path.
  const mine = withPictures("이 그림처럼", [{ path: "/Users/a/내 그림 1.PNG", url: "" }, { path: "/tmp/b.jpg", url: "" }], false);
  expect(partsOfMessage(mine).filter((p) => p.picture).map((p) => p.text)).toEqual(["/Users/a/내 그림 1.PNG", "/tmp/b.jpg"]);
  for (const words of ["//server/a.png", "/\\server\\a.png", "\\\\server\\a.png", "see https://a.dev/b.png", "src/logo.png", "/tmp/a.png.bak", "/tmp/notes.md"]) expect(partsOfMessage(words).some((p) => p.picture)).toBe(false);
  expect(partsOfMessage("no picture-1.png here")).toEqual([{ text: "no picture-1.png here", picture: false }]);
});
