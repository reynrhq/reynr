import { expect, it } from "vitest";
import { cloneAddress, cloneName, folderAbove } from "../cloneAddress";

it.each([
  ["https://github.com/reynrhq/reynr", "https://github.com/reynrhq/reynr", "reynr"],
  [" https://github.com/reynrhq/reynr.git\n", "https://github.com/reynrhq/reynr.git", "reynr"],
  ["https://github.com/reynrhq/reynr/tree/main/docs?x=1#y", "https://github.com/reynrhq/reynr", "reynr"],
  ["github.com/reynrhq/reynr/", "https://github.com/reynrhq/reynr", "reynr"],
  ["reynrhq/reynr", "https://github.com/reynrhq/reynr", "reynr"],
  ["git clone git@github.com:reynrhq/reynr.git", "git@github.com:reynrhq/reynr.git", "reynr"],
  ["gh repo clone reynrhq/reynr", "https://github.com/reynrhq/reynr", "reynr"],
  ["https://gitlab.com/group/part/app.js.git", "https://gitlab.com/group/part/app.js.git", "app.js"],
  ["ssh://git@host:2222/team/.config", "ssh://git@host:2222/team/.config", "config"],
])("%s", (pasted, address, name) => {
  expect(cloneAddress(pasted)).toBe(address);
  expect(cloneName(address)).toBe(name);
});

it.each(["", "reynr", "https://github.com", "https://github.com/reynrhq", "file:///etc/x", "ext::sh -c x", "/Users/me/app", "C:\\app", "--upload-pack=x", "http://a.b/c"])("no address: %s", (text) => {
  expect(cloneAddress(text)).toBeNull();
});

it("finds the folder above", () => {
  expect(["/Users/me/projects/shop", "/shop/", "C:\\work\\app", "C:\\app"].map(folderAbove)).toEqual(["/Users/me/projects", "/", "C:\\work", "C:\\"]);
});
