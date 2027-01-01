import { describe, expect, it } from "vitest";
import { joinedRows, linkedPlace, namedIn, placeMenu, readPlace } from "../places";

const names = (text: string) => namedIn(text).map((n) => (n.line ? `${n.path}@${n.line}` : n.path));

describe("namedIn", () => {
  it.each([
    ["고친 파일은 src/cart.ts에 있습니다.", ["src/cart.ts"]],
    ["src/cart.ts:12에서 고쳤고, (docs/ko/design.md)도 봤습니다.", ["src/cart.ts@12", "docs/ko/design.md"]],
    ["Look at src/lib/a.ts:3:7, then ~/shots/one.png.", ["src/lib/a.ts@3", "~/shots/one.png"]],
    ['"/Users/me/화면 1.png" 그림', ["/Users/me/화면 1.png"]],
    ["/var/T/스크린샷\\ 2026.png 확인", ["/var/T/스크린샷 2026.png"]],
    ["/Users/me/shop 폴더에", ["/Users/me/shop"]],
    ["C:\\Users\\me\\a.txt", ["C:\\Users\\me\\a.txt"]],
    ["/model https://example.com/a/b index.html //server/share", []],
    ["README.md를 고쳤고 `작업 계획.md`와 CHANGES.markdown.", ["README.md", "작업 계획.md", "CHANGES.markdown"]],
  ])("%s", (text, found) => expect(names(text)).toEqual(found));

  it("marks just the path", () => {
    const text = "파일 (src/cart.ts:12)을";
    const [n] = namedIn(text);
    expect(text.slice(n.start, n.end)).toBe("src/cart.ts:12");
  });
});

it("a command, an address or a shared folder is no path", () => {
  for (const text of ["/model", "npm test", "https://a.b/c", "\\\\server\\share"]) expect(readPlace(text)).toBeNull();
});

it.each([
  ["README.md", { path: "README.md" }],
  ["docs/a%20b.md#install", { path: "docs/a b.md" }],
  ["src/cart.ts#L12-L20", { path: "src/cart.ts", line: 12 }],
  ["file:///Users/me/a.md", { path: "/Users/me/a.md" }],
  ["file:///C:/work/a.md", { path: "C:/work/a.md" }],
  ["file://server/share/a.md", null],
  ["//server/share/a.md", null],
  ["https://a.b/c.md", null],
  ["#top", null],
  ["about", null],
])("a link to %s", (href, to) => expect(linkedPlace(href)).toEqual(to));

it("of what is outside the project only documents open", () => {
  const opened: unknown[][] = [];
  const labels = (path: string, inside: string | null, is_dir = false) => {
    const entries = placeMenu("en", { path, inside, is_dir }, 3, (...to) => opened.push(to)) as { label: string; onSelect: () => void }[];
    const first = entries.find((e) => e.label === "Open in Reynr");
    first?.onSelect();
    return Boolean(first);
  };
  expect(labels("/w/a.ts", "a.ts")).toBe(true);
  expect(labels("/tmp/a.md", null)).toBe(true);
  expect([labels("/tmp/a.sh", null), labels("/tmp/a.md", null, true), labels("/w/docs", "docs", true)]).toEqual([false, false, false]);
  expect(opened).toEqual([["a.ts", 3], ["/tmp/a.md", undefined, true]]);
});

it("puts a path together that the program broke at the edge", () => {
  const rows = [
    { text: "  See", wrapped: false },
    { text: "  /private/tmp/shots", wrapped: false },
    { text: "  /one.png", wrapped: false },
    { text: "", wrapped: false },
  ];
  const row = (y: number) => rows[y] ?? null;
  for (const y of [1, 2]) {
    const { text, at } = joinedRows(row, y, 22);
    const [n] = namedIn(text);
    expect(n.path).toBe("/private/tmp/shots/one.png");
    expect([at[n.start], at[n.end - 1]]).toEqual([{ x: 2, y: 1 }, { x: 9, y: 2 }]);
  }
  expect(joinedRows(row, 0, 22).text).toBe("  See");
});
