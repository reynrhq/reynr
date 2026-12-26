import { expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import { attachColorNotice } from "../colorNotice";
import { attachEnterKeys } from "../enterKeys";

/** A terminal that only keeps what was registered and sent. */
function fake() {
  const handlers: { id: { prefix?: string; intermediates?: string; final: string }; run: (p: number[]) => boolean }[] = [];
  const input = vi.fn();
  const term = { input, parser: { registerCsiHandler: (id: never, run: never) => (handlers.push({ id, run }), { dispose() {} }) } } as unknown as Terminal;
  const csi = (prefix: string, params: number[], final: string, intermediates?: string) =>
    handlers.filter((h) => h.id.prefix === prefix && h.id.final === final && h.id.intermediates === intermediates).forEach((h) => h.run(params));
  return { term, input, csi };
}

it("tells omp that it can say when the window turns dark or light", () => {
  const { term, input, csi } = fake();
  const notice = attachColorNotice(term, () => false);
  csi("?", [2031], "p", "$");
  expect(input).toHaveBeenLastCalledWith("\x1b[?2031;2$y", false);
  notice.changed(true);
  expect(input).toHaveBeenCalledTimes(1);
  csi("?", [2031], "h");
  notice.changed(true);
  expect(input).toHaveBeenLastCalledWith("\x1b[?997;1n", false);
});

it("knows both ways a CLI asks for Shift+Enter to be told apart", () => {
  const { term, csi } = fake();
  const keys = attachEnterKeys(term, () => true, () => false);
  const shift = () => keys.send({ key: "Enter", shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, type: "keydown", preventDefault() {} } as KeyboardEvent);
  expect(shift()).toBe(false);
  csi("=", [1, 1], "u");
  expect(shift()).toBe(true);
  csi("=", [0, 1], "u");
  expect(shift()).toBe(false);
  csi(">", [5], "u");
  expect(shift()).toBe(true);
  csi("<", [1], "u");
  expect(shift()).toBe(false);
});
