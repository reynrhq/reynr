import { describe, expect, it } from "vitest";

const sources = import.meta.glob<string>(["/src/**/*.ts", "/src/**/*.tsx", "!/src/**/__tests__/**"], { query: "?raw", import: "default", eager: true });

describe("Korean words", () => {
  it("never shows both forms of a particle", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const both = /이\(가\)|가\(이\)|을\(를\)|를\(을\)|은\(는\)|는\(은\)|과\(와\)|와\(과\)|\(으\)로/;
    expect(Object.entries(sources).flatMap(([file, text]) => text.split("\n").filter((l) => both.test(l)).map((l) => `${file}: ${l.trim().slice(0, 120)}`))).toEqual([]);
  });
});
