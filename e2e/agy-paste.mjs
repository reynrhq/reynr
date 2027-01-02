// For a while: which ways of pasting the path of a picture Antigravity takes as a picture.
import { realpathSync } from "node:fs";

export async function tryPastes({ id, page, pane, screen, sleep, file, picture }) {
  const write = (data) => page.evaluate(([sessionId, data]) => window.__TAURI_INTERNALS__.invoke("write_session", { sessionId, data }), [id, data]);
  const pasted = (text) => `\x1b[200~${text}\x1b[201~`;
  const keys = (text) => [...text].map((c) => `\x1b[0;0;${c.codePointAt(0)};1;0;1_`).join("");
  const long = realpathSync.native(file);
  const ways = {
    "two lines": pasted("first line\nsecond line"),
    "as given": pasted(file),
    "long name": pasted(long),
    "forward slashes": pasted(long.replaceAll("\\", "/")),
    "in quotes": pasted(`"${long}"`),
    "double backslashes": pasted(long.replaceAll("\\", "\\\\")),
    "file address": pasted(`file:///${long.replaceAll("\\", "/").replace(/^\//, "")}`),
    "without marks": long,
    "marks as keys": keys(pasted(long)),
    "marks as keys, as given": keys(pasted(file)),
  };
  console.log("given", file, "long", long);
  await pane(id).getByRole("button", { name: "터미널", exact: true }).click();
  for (const [name, data] of Object.entries(ways)) {
    await write(data);
    await sleep(1800);
    console.log(`TRY ${name}: ${JSON.stringify(await screen(id)).slice(-900)}`);
    await picture(`try ${name}`);
    for (let i = 0; i < 4; i++) { await write("\x15"); await write("\x7f"); await sleep(120); }
    await sleep(500);
  }
}
