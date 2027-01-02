// Presses through the built screens (dist) in WebKit, the engine of the macOS app, with a stand-in
// for the Rust side (fake-app.js). The real app with real CLIs is tested by windows.mjs.
// node e2e/screens.mjs [webkit|chromium]  (THEME=light for the light theme, PICTURES=folder to keep pictures)
import { keepRules } from "./page-rules.mjs";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import * as playwright from "playwright-core";

const engine = process.argv[2] ?? "webkit";
const here = import.meta.dirname;
const root = process.env.DIST ? resolve(process.env.DIST) : join(here, "../dist");
const pictures = process.env.PICTURES;
if (pictures) mkdirSync(pictures, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  let file = join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, "index.html");
  res.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
  res.end(readFileSync(file));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await playwright[engine].launch();
const fake = readFileSync(join(here, "fake-app.js"), "utf8").trim();

let failed = 0;
function ok(what, passed, detail = "") {
  if (!passed) failed += 1;
  console.log(`${passed ? "ok  " : "FAIL"} ${what}${passed ? "" : ` ${JSON.stringify(detail)}`}`);
}
/** On a busy computer a frame can take long to come, and only what was drawn counts. */
const painted = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
async function until(check, seconds = 5) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 60));
  }
}

// All at once are too many for the small machines of the CI.
let free = 6;
const waiting = [];
async function test(name, options, run) {
  if (process.env.ONLY && !name.startsWith(process.env.ONLY)) return;
  if (free > 0) free -= 1;
  else await new Promise((go) => waiting.push(go));
  try {
    await press(name, options, run);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free += 1;
  }
}

async function press(name, options, run) {
  const { lang = "en", settings = {}, width = 1280, setup = "" } = options;
  const context = await browser.newContext({ viewport: { width, height: options.height ?? 780 }, locale: lang === "ko" ? "ko-KR" : "en-US" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The CI's Macs drop graphics connections by themselves. The test graphics-lost covers what follows.
  page.on("console", (m) => m.type() === "error" && m.text() !== "WebGL: context lost." && errors.push(m.text()));
  await page.route("https://api.github.com/**", (r) =>
    r.fulfill({ json: { tag_name: "v99.0.0", html_url: "https://github.com/reynrhq/reynr/releases/tag/v99.0.0" } })
  );
  const app = fake.slice(fake.indexOf("(({lang})"));
  await page.addInitScript(keepRules);
  await page.addInitScript({ content: `if(window===top){window.__settings=${JSON.stringify({ ...(process.env.THEME && { theme: process.env.THEME }), ...settings })};${app}(${JSON.stringify({ lang })});${setup}}` });
  const t = {
    page,
    ok: (what, passed, detail) => ok(`${name}: ${what}`, passed, detail),
    // The last screen is kept anyway. This keeps one on the way.
    look: async (part) => pictures && page.screenshot({ path: join(pictures, `${name}-${part}.png`) }),
    button: (text) => page.getByRole("button", { name: text, exact: true }).filter({ visible: true }).first(),
    ids: (prefix) => page.evaluate((p) => [...document.querySelectorAll(`aside [data-order^=${p}]`)].map((e) => e.dataset.order).join(""), prefix),
    calls: (command) => page.evaluate((c) => window.__demo.calls.filter(([n]) => n === c).map(([, a]) => a), command),
    row: (id) => page.locator(`aside [data-order="${id}"]`).first(),
    async drag(id, to, { drop = true } = {}) {
      // The list to review can still appear above and push the row down, and the press would miss it.
      let from = await t.row(id).boundingBox();
      for (let still = 0; still < 4; ) {
        await page.waitForTimeout(100);
        const now = await t.row(id).boundingBox();
        still = now.y === from.y ? still + 1 : 0;
        from = now;
      }
      await page.mouse.move(from.x + 60, from.y + 12);
      await page.mouse.down();
      await page.mouse.move(from.x + 60, from.y + 22, { steps: 3 });
      // Measured now, because the list above may have changed while dragging.
      const box = await t.row(to).boundingBox();
      await page.mouse.move(from.x + 62, box.y + 2, { steps: 4 });
      if (drop) await page.mouse.up();
    },
  };
  try {
    // The CI's Windows machines sometimes drop a connection to this very computer, and the page stays empty.
    let dropped = false;
    page.on("requestfailed", (r) => (dropped ||= r.url().startsWith(url)));
    await page.goto(url).catch(async (e) => {
      if (!/ERR_CONNECTION_/.test(String(e))) throw e;
      console.log(`${name}: no connection to this computer, trying again`);
      await page.waitForTimeout(1000);
      errors.length = 0;
      await page.goto(url);
    });
    const empty = await t.row("p1").waitFor({ timeout: 12000 }).then(() => false, () => true);
    // Without its style sheet the page has all its parts too.
    if (dropped) {
      console.log(`${name}: a file of the page was not loaded, loading it again`);
      errors.length = 0;
      await page.goto(url);
    }
    if (dropped || empty) await t.row("p1").waitFor();
    // The list to review appears above a moment later and pushes the tasks down. A press would hit the wrong one.
    const places = () => page.evaluate(() => [...document.querySelectorAll("aside [data-order]")].map((e) => Math.round(e.getBoundingClientRect().top)).join());
    for (let was = "", still = 0; still < 4; ) {
      await page.waitForTimeout(100);
      const now = await places();
      still = now === was ? still + 1 : 0;
      was = now;
    }
    await run(t);
    if (pictures) {
      await page.waitForTimeout(400); // Dialogs fade in.
      await page.screenshot({ path: join(pictures, `${name}.png`) });
    }
    const broken = await page.evaluate(() => window.__rules ?? []);
    t.ok("the rules for every page hold", broken.length === 0, broken);
    t.ok("nothing sticks out", !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)));
  } catch (e) {
    t.ok("finished", false, String(e).slice(0, 600));
    if (pictures) await page.screenshot({ path: join(pictures, `${name}-failed.png`) }).catch(() => {});
  }
  t.ok("no errors in the page", errors.length === 0, errors.slice(0, 3));
  await context.close();
}

/** Claude Code with its list of models: what the keys do in it. */
const MODEL_MENU = `const rule = "▔".repeat(60); const names = ["Default (recommended)", "Opus", "Haiku"]; const levels = ["Low", "Medium", "High", "Max"]; let at = 0, level = 1, open = false, set = [0, 1], typed = "";
      const mode = ["manual mode", "accept edits", "plan mode"]; let m = 0;
      const box = () => "❯ go\\r\\n⏺ Done\\r\\n" + "─".repeat(40) + "\\r\\n❯ \\r\\n" + "─".repeat(40) + "\\r\\n  ⏵⏵ " + mode[m] + " on (shift+tab to cycle)\\r\\n";
      const list = () => "\\r\\n" + rule + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + names.map((n, i) => (i === at ? "  ❯ " : "    ") + (i + 1) + ". " + (n + (i === set[0] ? " ✔" : "")).padEnd(25) + "  Opus 5.6 · For work").join("\\r\\n") + "\\r\\n\\r\\n  ◐ " + levels[level] + " effort ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel";
      const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H" + (open ? list() : box())); window.__demo.screens.s3 = box(); window.__set = () => [names[set[0]], levels[set[1]], window.__how];
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { open = true; at = set[0]; level = set[1]; setTimeout(draw, 60); }
        if (cmd === "shown_model") return names[set[0]] + " · " + levels[set[1]].toLowerCase();
        if (cmd === "write_session" && args.sessionId === "s3") { const d = args.data;
          if (open) { if (/\\x1b[\\[O]A/.test(d)) at = Math.max(0, at - 1); else if (/\\x1b[\\[O]B/.test(d)) at = Math.min(2, at + 1); else if (/\\x1b[\\[O]C/.test(d)) level = Math.min(3, level + 1); else if (/\\x1b[\\[O]D/.test(d)) level = Math.max(0, level - 1);
            else if (d === "\\r" || d === "s") { set = [at, level]; window.__how = d; open = false; } else if (d === "\\x1b") { if (window.__late) setTimeout(() => { open = false; draw(); }, window.__late); else open = false; } }
          else if (d === "\\x1b[Z") m = (m + 1) % 3;
          setTimeout(draw, 20); } return r; };`;

const chat = async (t, names, status) => {
  await t.row("s3").click();
  const pane = t.page.locator('[data-session-pane="s3"]');
  await pane.getByRole("button", { name: names.chat, exact: true }).click();
  // It is loaded when it is first opened.
  await pane.locator(".reynr-chat").waitFor();
  // The card with the changes comes when the work is done.
  if (status === "working") return;
  await t.button(names.undo).waitFor();
};
// Their times stay the same each time they are read, as in a real record.
/** Answers in the many ways models write Markdown, for `copy-same`. */
const WRITTEN = [
  "## Heading\nText right below, no empty line.\n### Next\n- one\n- two",
  "## Heading\n\nText after an empty line.\n\n\nTwo empty lines above.",
  "* star\n* list with __bold__ and _slanted_\n\n+ plus\n+ list",
  "1. one\n1. also one\n1. three",
  "1) first\n2) second\n   continues here\n\n   and a paragraph",
  "- a\n\n- b with a gap\n    - four spaces in\n    - more\n- c",
  "Line one\nline two\n***\nAfter a line\n- [ ] open\n- [X] done",
  "|a|b|\n|-|:-:|\n|1|2 **b**|\nText after\n\n```\ncode\n\n  more\n```\nEnd `x`",
  "~~~py\nprint(1)\n~~~\nAfter",
  "Title\n=====\nBody **설정 > +**에서 5~10 <kbd>Esc</kbd><br>next\n> quote\n> goes on\nlazy",
  "> [!WARNING]\n> Careful\n> - item\n\nSee https://a.dev/x_y and <https://b.dev>, \\*not slanted\\*",
  "**결론:** 됩니다.\n\n2. two\n3. three\n\n[link]: https://a.dev\n\nA [link] here"
];
const LONG = `[0, 1, 2, 3].map((i) => ({ prompt: "Question " + (i + 1), reply: "Answer " + (i + 1), at: new Date(Date.UTC(2026, 0, 1, 9, i)).toISOString(), ended: null, from: i * 100, tools: 0, steps: [], helpers: [] }))`;
const EN = { chat: "Chat", undo: "Undo only this", tell: "Tell the agent", box: "Your message" };
const KO = { chat: "채팅", undo: "이 작업만 되돌리기", tell: "에이전트에게 알리기", box: "지시 입력" };

await Promise.all([
  test("order", {}, async (t) => {
    const { page, ok } = t;
    await t.drag("p4", "p2");
    ok("a project is dragged", await until(async () => (await t.ids("p")) === "p1p4p2p3"), await t.ids("p"));
    await t.drag("p3", "p1", { drop: false });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    ok("Escape leaves it", (await t.ids("p")) === "p1p4p2p3", await t.ids("p"));
    const active = () => page.evaluate(() => document.querySelector("aside [aria-current]")?.closest("[data-order]")?.dataset.order);
    const before = await active();
    await t.drag("s3", "s1");
    ok("a task is dragged", await until(async () => (await t.ids("s")) === "s3s1s2"), await t.ids("s"));
    ok("dragging does not open it", (await active()) === before, await active());
    await t.row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move up" }).click();
    ok("a task moves from the menu", (await t.ids("s")) === "s3s2s1", await t.ids("s"));
    await t.row("s1").click();
    ok("a click still opens it", (await active()) === "s1", await active());
    await page.reload();
    await t.row("p1").waitFor();
    ok("kept after a restart", await until(async () => (await t.ids("p")) === "p1p4p2p3" && (await t.ids("s")) === "s3s2s1"), [await t.ids("p"), await t.ids("s")]);
    ok("the task that was open is open again", await until(async () => (await active()) === "s1"), await active());
  }),

  test("order-tall", {}, async (t) => {
    const { page, ok } = t;
    let was = "";
    const drop = async (id, to, down) => {
      // The places are measured, so the list must have come to rest. A CI Mac once missed the first drag.
      const places = () => page.evaluate(() => [...document.querySelectorAll("aside [data-order^=p]")].map((e) => [e.dataset.order, e.getBoundingClientRect().top, e.getBoundingClientRect().height].join(" ")).join(", "));
      for (let before = ""; before !== (before = await places()); ) await page.waitForTimeout(100);
      was = await places();
      const from = await t.row(id).boundingBox();
      await page.mouse.move(from.x + 60, from.y + 12);
      await page.mouse.down();
      await page.mouse.move(from.x + 60, from.y + 24, { steps: 3 });
      await page.mouse.move(from.x + 62, (await t.row(to).boundingBox()).y + down, { steps: 6 });
      const selected = await page.evaluate(() => String(getSelection()));
      ok(`no text is selected while dragging ${id}`, selected === "", selected);
      await page.mouse.up();
      await page.waitForTimeout(100);
      return t.ids("p");
    };
    // p1 has its tasks open, so it is several times as tall as its name.
    ok("up, onto the last task of the one above", (await drop("p2", "p1", 130)) === "p2p1p3p4", [await t.ids("p"), was]);
    ok("down, onto the name of the one below", (await drop("p2", "p1", 12)) === "p1p2p3p4", [await t.ids("p"), was]);
    ok("a tall one down, onto the next name", (await drop("p1", "p2", 12)) === "p2p1p3p4", [await t.ids("p"), was]);
    ok("back on itself changes nothing", (await drop("p1", "p1", 60)) === "p2p1p3p4", [await t.ids("p"), was]);
    ok("another one down", (await drop("p3", "p4", 12)) === "p2p1p4p3", [await t.ids("p"), was]);
  }),

  ...[["en", EN, 1280], ["ko", KO, 900]].map(([lang, names, width]) =>
    test(`tell-${lang}`, { lang, width }, async (t) => {
      const { page, ok } = t;
      await chat(t, names);
      const box = page.getByRole("textbox", { name: names.box }).filter({ visible: true });
      await box.fill("draft");
      await t.button(names.undo).click();
      await t.button(names.tell).click();
      ok("the message names the files", await until(async () => /^draft .*checkout\.ts, src\/lib\/checkout\.test\.ts/.test(await box.inputValue())), await box.inputValue());
      ok("nothing was sent", (await t.calls("prompt_session")).length === 0);
      await box.press("Enter");
      ok("sent once", await until(async () => (await t.calls("prompt_session")).length === 1));
      ok("the note goes away once told", await until(async () => !(await t.button(names.tell).isVisible())));
    })
  ),

  // Drawn as Claude Code 2.1.358 does: the cursor on the first letter, the rest faint.
  ...[
    ["suggestion-en", "en", EN, "\\x1b[7mr\\x1b[27m\\x1b[2mun the tests\\x1b[0m", "run the tests"],
    ["suggestion-ko", "ko", KO, "\\x1b[7m테\\x1b[27m\\x1b[2m스트를 돌려 줘\\x1b[0m", "테스트를 돌려 줘"],
    // Light themes draw it grey instead of faint.
    ["suggestion-light", "ko", KO, "\\x1b[7m테\\x1b[27m\\x1b[38;2;95;95;95m스트를 돌려 줘\\x1b[0m", "테스트를 돌려 줘"],
    ["suggestion-light-ansi", "en", EN, "\\x1b[7mr\\x1b[27m\\x1b[90mun the tests\\x1b[0m", "run the tests"],
    ["suggestion-light-example", "en", EN, '\\x1b[38;2;95;95;95mTry "fix the build"\\x1b[0m', null],
    ["suggestion-command", "en", EN, "\\x1b[38;2;76;76;238m/model\\x1b[0m\\x1b[7m \\x1b[27m", null],
    ["suggestion-typed", "en", EN, "run the tests\\x1b[7m \\x1b[27m", null],
    ["suggestion-example", "en", EN, '\\x1b[7mT\\x1b[27m\\x1b[2mry "fix the build"\\x1b[0m', null],
    // Answered, but a command still runs in the background.
    ["suggestion-background", "en", EN, "\\x1b[7mr\\x1b[27m\\x1b[2mun the tests\\x1b[0m", "run the tests", "working"],
    ["suggestion-queued", "en", EN, "\\x1b[7mP\\x1b[27m\\x1b[2mress up to edit queued messages\\x1b[0m", null, "working"],
  ].map(([name, lang, names, drawn, message, status = "done"]) =>
    test(name, { lang, settings: name.includes("light") ? { theme: "light" } : {}, setup: `window.__demo.metas[2].status.status = "${status}"; window.__demo.screens.s3 += '${"─".repeat(40)}\\r\\n❯ ${drawn}\\r\\n${"─".repeat(40)}\\r\\n  auto mode on\\r\\n';` }, async (t) => {
      const { page, ok } = t;
      await chat(t, names, status);
      const box = page.getByRole("textbox", { name: names.box }).filter({ visible: true });
      const use = page.getByRole("button", { name: lang === "ko" ? "Tab으로 채우기" : "Tab to use" });
      if (!message) {
        await page.waitForTimeout(1500);
        return ok("is not taken for a suggestion", (await use.count()) === 0, await box.getAttribute("placeholder"));
      }
      ok("shown", await until(async () => (await box.getAttribute("placeholder")) === message), await box.getAttribute("placeholder"));
      await box.fill("a");
      ok("gone while writing", await until(async () => (await use.count()) === 0));
      await box.fill("");
      await use.waitFor();
      await box.press("Tab");
      ok("Tab fills it in", (await box.inputValue()) === message, await box.inputValue());
      await box.fill("");
      await use.waitFor();
      await box.press("ArrowRight");
      ok("the right arrow does too", (await box.inputValue()) === message, await box.inputValue());
      // Home does not move the caret on macOS.
      await box.evaluate((e) => e.setSelectionRange(0, 0));
      await box.press("ArrowRight");
      await box.press("x");
      ok("and still moves in a text", (await box.inputValue()) === message.slice(0, 1) + "x" + message.slice(1), await box.inputValue());
      await box.fill(message);
      ok("nothing was sent", (await t.calls("prompt_session")).length === 0);
      await box.press("Enter");
      ok("Enter sends it", await until(async () => (await t.calls("prompt_session")).length === 1));
    })
  ),

  // A long answer still being written, looked at from the terminal and back.
  ...["working", "done"].map((status) =>
    test(`chat-opened-${status}`, { setup: `window.__demo.metas[2].status.status = "${status}"; window.__long = (n) => { const base = ${LONG}; base[base.length - 1].reply = Array.from({ length: n }, (_, i) => "Step " + (i + 1) + " is done, and this is what it changed.").join("\\n\\n"); window.__demo.talk = base; }; window.__long(40);` }, async (t) => {
      const { page, ok } = t;
      const place = () =>
        page.evaluate(() => {
          const chat = document.querySelector(".reynr-chat");
          let moved = 0;
          for (let e = chat?.parentElement; e; e = e.parentElement) moved += e.scrollTop;
          const last = chat && [...chat.querySelectorAll("article")].pop();
          return chat && { moved, left: Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight), question: Math.round(last.getBoundingClientRect().top - chat.getBoundingClientRect().top) };
        });
      const right = async () => {
        const p = await place();
        return p && p.moved === 0 && p.left < (status === "working" ? 24 : 2);
      };
      const where = status === "working" ? "at what is being written" : "at the end";
      await chat(t, EN, "working");
      ok(`opens ${where}`, await until(right), await place());
      await t.button("Terminal").click();
      await page.waitForTimeout(300);
      await page.evaluate(() => window.__long(60));
      await t.button("Chat").click();
      await page.waitForTimeout(1500);
      ok(`comes back ${where}`, await until(right), await place());
      if (status !== "working") {
        // A new question goes to the top. Left without scrolling, that is not a place of the reader's own.
        await page.evaluate(() => { const D = window.__demo; const l = D.talk[D.talk.length - 1]; D.talk = [...D.talk, { ...l, prompt: "One more", from: l.from + 100, at: new Date(Date.parse(l.at) + 6e4).toISOString() }]; });
        ok("a new question goes to the top", await until(async () => Math.abs((await place())?.question ?? 99) < 4), await place());
        await t.row("s1").click();
        await page.waitForTimeout(500);
        await t.row("s3").click();
        await page.waitForTimeout(1500);
        ok("then opens at the end", await until(right), await place());
        return;
      }
      await page.evaluate(() => window.__long(80));
      await page.getByText("Step 80 is done").waitFor({ state: "attached", timeout: 15000 });
      ok("stays with it as it grows", await until(right), await place());
      await page.locator(".reynr-chat").hover();
      await page.mouse.wheel(0, -600);
      await page.waitForTimeout(500);
      const before = await page.evaluate(() => document.querySelector(".reynr-chat").scrollTop);
      await page.evaluate(() => window.__long(100));
      await page.getByText("Step 100 is done").waitFor({ state: "attached", timeout: 15000 });
      await page.waitForTimeout(300);
      const after = await page.evaluate(() => document.querySelector(".reynr-chat").scrollTop);
      ok("stays where the reader scrolled up to", Math.abs(after - before) < 4, { before, after });
    })
  ),

  ...["done", "working"].map((status) =>
    test(`quick-to-project-${status}`, { lang: "ko", setup: `const q = structuredClone(window.__demo.metas[2]); q.session_id = "q1"; q.project_id = "__kitdeck_quick_chat__"; q.title = "환불 규칙 질문"; q.status.status = "${status}"; window.__demo.metas.push(q);` }, async (t) => {
      const { page, ok } = t;
      await t.drag("q1", "p2", { drop: false });
      const can = status === "done";
      // A hand follows the project when the list moves under it.
      const says = await until(async () => {
        const box = await t.row("p2").boundingBox();
        await page.mouse.move(box.x + 60, box.y + 14, { steps: 3 });
        return (await page.getByText(can ? "여기로 옮기기" : "작업이 끝난 뒤 옮길 수 있습니다").count()) === 1;
      });
      ok("says what will happen", says, says ? "" : await page.locator("aside").first().innerText());
      ok("no text is selected", (await page.evaluate(() => String(getSelection()))) === "");
      if (pictures) await page.screenshot({ path: join(pictures, `quick-drag-${status}.png`) });
      await page.mouse.up();
      const dialog = page.getByRole("dialog");
      if (!can) {
        await page.waitForTimeout(400);
        return ok("nothing happens while it works", (await dialog.count()) === 0);
      }
      await dialog.waitFor();
      ok("asks first, with the project chosen", (await dialog.getByRole("radio", { checked: true }).textContent()).startsWith("docs"));
      ok("the projects keep their order", (await t.ids("p")) === "p1p2p3p4", await t.ids("p"));
      ok("nothing is left behind", (await page.locator(".reynr-drag-ghost").count()) === 0 && (await page.getByText("여기로 옮기기").count()) === 0);
    })
  ),

  // A notice goes by itself after six seconds, which a slow machine takes to press the buttons.
  test("notices", { setup: `localStorage.setItem("reynr.notifications.v1", "true"); const later = window.setTimeout; window.setTimeout = (run, ms, ...a) => later(run, ms === 6000 ? 60000 : ms, ...a);` }, async (t) => {
    const open = (button) => button.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    await t.row("s3").click();
    await t.page.waitForTimeout(500);
    // The tasks that kept running are in the list, with nothing to press about it.
    t.ok("starts without one", (await t.page.getByRole("button", { name: "Dismiss" }).count()) === 0);
    await t.page.evaluate(() => { window.__demo.status("s1", "working"); });
    await t.page.waitForTimeout(100);
    await t.page.evaluate(() => { window.__demo.status("s1", "done"); });
    const notice = t.page.getByText(/ finished \(shop\)$/).first();
    await notice.waitFor();
    for (const name of [EN.chat, "Terminal"]) t.ok(`leaves ${name} free`, await open(t.button(name)));
    await t.page.getByRole("button", { name: /^shop: / }).click();
    const dialog = t.page.locator(".reynr-overlay");
    for (const name of ["Plan", "Edit roles", "Close"]) t.ok(`leaves ${name} in a dialog free`, await open(dialog.getByRole("button", { name, exact: true }).first()));
    t.ok("is still there", await notice.isVisible());
  }),
  // An error is no question: nothing turns any more and the next message goes out.
  test("failed", { setup: `window.__demo.metas[2].status = { status: "failed", message: '429 {"error":{"message":"The limit is reached"}}', source: "osc" };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const why = page.locator("[data-failed]").filter({ visible: true });
    ok("says why it stopped", await until(async () => (await why.innerText().catch(() => "")).trim() === "The limit is reached"), await why.allInnerTexts());
    ok("nothing turns", (await page.locator(".reynr-chat .animate-spin").count()) === 0);
    ok("the list shows it too", (await page.getByRole("img", { name: "Stopped by an error" }).filter({ visible: true }).count()) > 0);
    ok("in words only", !(await page.locator("aside").first().innerText()).includes("429"));
    await t.look("failed");
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("go on");
    await box.press("Enter");
    ok("the next message is sent", await until(async () => (await t.calls("prompt_session")).length === 1), await t.calls("prompt_session"));
  }),
  test("stop-helpers", { setup: `window.__demo.metas[2].status.status = "working"; window.__demo.screens.s3 = "❯ go\\r\\n⏺ Started\\r\\n✻ Waiting for 2 background agents to finish\\r\\n${"─".repeat(40)}\\r\\n❯ \\r\\n${"─".repeat(40)}\\r\\n  ⏸ manual mode on\\r\\n";` }, async (t) => {
    await t.row("s3").click();
    await t.button(EN.chat).click();
    await t.button("Stop").click();
    const keys = async () => (await t.calls("write_session")).map((c) => c.data).filter((d) => d === "\x18\x0b" || d === "\x1b").length;
    t.ok("asks Claude Code to stop its agents", await until(async () => (await keys()) === 1), await t.calls("write_session"));
    await t.page.evaluate(() => window.__demo.out("s3", "ctrl+x ctrl+k again to stop background agents\r\n"));
    t.ok("and says so again when asked", await until(async () => (await keys()) === 2), await t.calls("write_session"));
    const said = t.page.locator("[data-stopped]").filter({ visible: true });
    await t.page.waitForTimeout(700);
    t.ok("says nothing while they still work", (await said.count()) === 0);
    await t.page.evaluate((line) => window.__demo.out("s3", `\x1b[2J\x1b[3J\x1b[H❯ go\r\n⏺ Started\r\n✻ Churned for 9s\r\n${line}\r\n❯ \r\n${line}\r\n  ⏸ manual mode on\r\n`), "─".repeat(40));
    t.ok("says that they were stopped", await until(async () => (await said.allInnerTexts()).join() === "You stopped 2 subagents"), await said.allInnerTexts());
    await t.look("stop-helpers");
  }),
  test("stop-both", { setup: `window.__demo.metas[2].status.status = "working"; window.__demo.screens.s3 = "❯ go\\r\\n⏺ 2 background agents launched\\r\\n✳ Thinking… (3s)\\r\\n${"─".repeat(40)}\\r\\n❯ \\r\\n${"─".repeat(40)}\\r\\n  ⏸ manual mode on\\r\\n";` }, async (t) => {
    await t.row("s3").click();
    await t.button(EN.chat).click();
    await t.button("Stop").click();
    const keys = async () => (await t.calls("write_session")).map((c) => c.data).filter((d) => d === "\x18\x0b" || d === "\x1b");
    t.ok("stops Claude Code, then its agents", await until(async () => (await keys()).join() === "\x1b,\x18\x0b"), await keys());
    await t.page.evaluate(() => window.__demo.out("s3", "ctrl+x ctrl+k again to stop background agents\r\n"));
    t.ok("and says so again when asked", await until(async () => (await keys()).length === 3), await keys());
  }),
  test("stop-command", { setup: `window.__demo.metas[2].status.status = "working"; window.__demo.screens.s3 = "❯ go\\r\\n⏺ Started\\r\\n✻ Churned for 1s · done 10:40 PM · 1 shell still running\\r\\n${"─".repeat(40)}\\r\\n❯ \\r\\n${"─".repeat(40)}\\r\\n  ⏸ manual mode on\\r\\n";` }, async (t) => {
    await t.row("s3").click();
    await t.button(EN.chat).click();
    await t.page.getByLabel(EN.box).waitFor();
    t.ok("has no button to stop what it cannot stop", await until(async () => !(await t.page.getByRole("button", { name: "Stop", exact: true }).filter({ visible: true }).count())));
  }),
  test("chat-paste", { setup: `window.__demo.names = ["src/cart/cart.ts", "src/lib/discard.ts", "src/my cart.md"];` }, async (t) => {
    await chat(t, EN);
    const { page } = t;
    const pane = page.locator('[data-session-pane="s3"]');
    const box = pane.getByLabel(EN.box);
    const paste = (type, text = "") => box.evaluate((el, [type, text]) => {
      const data = new DataTransfer();
      const dot = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
      if (type) data.items.add(new File([dot], "image.png", { type }));
      if (text) data.setData("text/plain", text);
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: data });
      return !el.dispatchEvent(e);
    }, [type, text]);
    const pictures = pane.locator(".reynr-composer img");
    await paste("image/png");
    await paste("image/png");
    t.ok("both pictures are shown", await until(async () => (await pictures.count()) === 2));
    t.ok("they are drawn", await pictures.first().evaluate((i) => i.complete && i.naturalWidth === 1));
    t.ok("text with a picture of it stays text", !(await paste("image/png", "a table")) && (await pictures.count()) === 2);
    t.ok("the page does not lose them", (await t.row("s1").click(), await t.row("s3").click(), await until(async () => (await pictures.count()) === 2)));
    await pane.getByRole("button", { name: "Remove picture 1" }).click();
    t.ok("one is taken out", (await pictures.count()) === 1);
    await box.fill("Like this");
    await box.press("Enter");
    t.ok("the path goes along", await until(async () => (await t.calls("prompt_session")).some((c) => c.text === "Like this /tmp/reynr-pasted/picture-2.png")), await t.calls("prompt_session"));
    t.ok("the box is empty again", await until(async () => (await pictures.count()) === 0 && (await box.inputValue()) === ""));
    await paste("image/png");
    await pictures.first().waitFor();
    await box.press("Enter");
    t.ok("a picture alone is sent", await until(async () => (await t.calls("prompt_session")).some((c) => c.text === "/tmp/reynr-pasted/picture-3.png")));
    await paste("image/png");
    await box.pressSequentially("see ");
  }),
  // A picture that is dropped looks like one that is pasted. Other files are written as before.
  test("chat-drop", {}, async (t) => {
    await chat(t, EN);
    const { page } = t;
    const pane = page.locator('[data-session-pane="s3"]');
    const box = pane.getByLabel(EN.box);
    const pictures = pane.locator(".reynr-composer img");
    const drop = async (...paths) => {
      const at = await box.boundingBox();
      await page.evaluate(([paths, x, y]) => window.__demo.emit("tauri://drag-drop", { paths, position: { x: x * devicePixelRatio, y: y * devicePixelRatio } }), [paths, at.x + 20, at.y + 10]);
    };
    await box.fill("Like this");
    await drop("/Users/a/my shot.PNG", "/Users/a/notes.md");
    t.ok("the picture is shown", await until(async () => (await pictures.count()) === 1));
    t.ok("only the other file is written", await until(async () => (await box.inputValue()) === "Like this /Users/a/notes.md "), await box.inputValue());
    await drop("/Users/a/my shot.PNG", "/Users/a/b.jpg");
    t.ok("the same one is not taken twice", (await until(async () => (await pictures.count()) === 2)) && (await page.waitForTimeout(200), await pictures.count()) === 2);
    await t.look("drop");
    await box.press("Enter");
    t.ok("the paths go along", await until(async () => (await t.calls("prompt_session")).some((c) => c.text === 'Like this /Users/a/notes.md "/Users/a/my shot.PNG" /Users/a/b.jpg')), await t.calls("prompt_session"));
    t.ok("and are not read out in the chat", await until(async () => (await pane.locator(".reynr-chat article img").count()) === 2) && !/my shot/.test(await pane.locator(".reynr-chat").innerText()));
    await drop("/Users/a/huge.png");
    t.ok("one that can't be shown keeps its path", await until(async () => (await box.inputValue()) === "/Users/a/huge.png "), await box.inputValue());
  }),
  test("chat-mention", { setup: `window.__demo.names = ["src/cart/cart.ts", "src/lib/discard.ts", "src/my cart.md"];` }, async (t) => {
    await chat(t, EN);
    const { page } = t;
    const pane = page.locator('[data-session-pane="s3"]');
    const box = pane.getByLabel(EN.box);
    const rows = pane.getByRole("listbox", { name: "Files" }).getByRole("option");
    const names = async () => (await rows.allInnerTexts()).map((r) => r.replace(/\s+/g, " ").trim());
    await box.pressSequentially("mail a@car");
    await page.waitForTimeout(300);
    t.ok("an address is no file", (await rows.count()) === 0);
    await box.fill("");
    await box.pressSequentially("look at @");
    t.ok("the project is listed first", await until(async () => (await names()).join().includes("package.json")), await names());
    await box.pressSequentially("car");
    t.ok("names that begin with it come first", await until(async () => (await names()).join("|") === "cart.ts src/cart|discard.ts src/lib|my cart.md src" || (await names())[0] === "cart.ts src/cart" && (await rows.count()) === 3), await names());
    await box.press("Escape");
    t.ok("Esc closes it and keeps the text", (await rows.count()) === 0 && (await box.inputValue()) === "look at @car");
    await box.press("Backspace");
    await page.waitForTimeout(250);
    t.ok("it stays closed for this word", (await rows.count()) === 0);
    await box.fill("");
    await box.pressSequentially("look at @cart.");
    await until(async () => (await rows.count()) === 2);
    await box.press("ArrowDown");
    await box.press("Enter");
    t.ok("the path is written, in quotes when it has a space", (await box.inputValue()) === 'look at "src/my cart.md" ', await box.inputValue());
    // All of it is selected before the next frame: the cursor was put back then, and Delete deleted nothing.
    await box.fill("");
    await box.pressSequentially("look at @cart.");
    await until(async () => (await rows.count()) === 2);
    const kept = await box.evaluate(async (e) => {
      e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      e.select();
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return [e.value, e.selectionStart, e.selectionEnd];
    });
    t.ok("what is selected right after that stays selected", kept[0].includes("cart") && kept[1] === 0 && kept[2] === kept[0].length, kept);
    // Enter comes before the files of the whole word are there.
    await box.fill("");
    await box.pressSequentially("look at @");
    await until(async () => (await names()).join().includes("package.json"));
    await box.pressSequentially("disc");
    await box.press("Enter");
    t.ok("a quick Enter takes the file that was named", await until(async () => (await box.inputValue()) === "look at src/lib/discard.ts "), await box.inputValue());
    t.ok("nothing was sent", (await t.calls("prompt_session")).length === 0);
    await box.pressSequentially("@cart");
    await rows.first().waitFor();
  }),
  // The list of a shorter word is still shown while the files of the whole word are looked for.
  ...["before", "after"].map((when) => test(`chat-mention-slow-${when}`, { setup: `window.__demo.names = ["src/cart/cart.ts", "src/lib/discard.ts", "src/my cart.md"]; const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "search_project_files" && a.query === "cart.") await new Promise((d) => { window.__give = d; }); return quick(c, a, ...r); };` }, async (t) => {
    await chat(t, EN);
    const pane = t.page.locator('[data-session-pane="s3"]'), box = pane.getByLabel(EN.box);
    const rows = pane.getByRole("listbox", { name: "Files" }).getByRole("option");
    await box.pressSequentially("look at @cart");
    await until(async () => (await rows.count()) === 2, 3);
    await t.page.waitForTimeout(300);
    await box.pressSequentially(".");
    await box.press("ArrowDown");
    // They come when the test says so, as a slow computer needs longer for the keys than any fixed time.
    if (when === "after") {
      t.ok("the files of the whole word are asked for", await until(() => t.page.evaluate(() => !!window.__give), 4));
      await t.page.evaluate(() => window.__give?.());
      await t.page.waitForTimeout(200);
      t.ok("the one that was chosen stays marked", (await rows.nth(1).getAttribute("aria-selected")) === "true");
    }
    await box.press("Enter");
    t.ok("Enter takes the one that was chosen", await until(async () => (await box.inputValue()) === 'look at "src/my cart.md" ', 3), await box.inputValue());
  })),
  test("chat-earlier", { setup: `const T = (s) => new Date(1767000000000 + s * 1000).toISOString(); window.__demo.talk = ["first", "second\\nline", "first"].map((prompt, i) => ({ prompt, reply: "ok " + i, at: T(i * 60), ended: T(i * 60 + 5), from: i + 1, tools: 0, steps: [], helpers: [] }));` }, async (t) => {
    await chat(t, EN, "working");
    const pane = t.page.locator('[data-session-pane="s3"]');
    const box = pane.getByLabel(EN.box);
    await pane.getByText("ok 2").waitFor();
    const seen = [];
    await box.focus();
    for (const key of ["ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"]) {
      await box.press(key);
      seen.push(await box.inputValue());
    }
    t.ok("up and down go through them, each once", JSON.stringify(seen) === JSON.stringify(["first", "second\nline", "second\nline", "first", ""]), seen);
    await box.press("ArrowUp");
    t.ok("it says where one is", await pane.getByText("Earlier message 1 of 2").isVisible());
    await box.press("Escape");
    t.ok("Esc empties the box", (await box.inputValue()) === "");
    await box.fill("mine");
    await box.press("ArrowUp");
    t.ok("what is being written is kept", (await box.inputValue()) === "mine");
    await box.fill("");
    await box.press("ArrowUp");
    const asked = pane.locator("article").first();
    await asked.hover();
    await asked.getByRole("button", { name: "Copy message" }).waitFor();
  }),
  test("chat-find", { setup: `const T = (s) => new Date(1767000000000 + s * 1000).toISOString(); window.__demo.talk = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ prompt: "Question " + i, reply: (i % 2 ? "The dis**count** is off." : "Nothing here.") + "\\n\\n" + Array(14).fill("Line").join("\\n\\n"), at: T(i * 60), ended: T(i * 60 + 5), from: i + 1, tools: 0, steps: [], helpers: [] })); window.__demo.tail = 5;` }, async (t) => {
    await chat(t, EN, "working");
    const { page } = t;
    const pane = page.locator('[data-session-pane="s3"]');
    await pane.getByText("Question 7").waitFor();
    const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
    const key = mac ? "Meta+f" : "Control+Shift+f";
    await pane.getByLabel(EN.box).focus();
    await page.keyboard.press(key);
    const find = pane.getByRole("search");
    const input = find.getByRole("textbox");
    t.ok("the key opens it with the cursor", await until(() => input.evaluate((i) => i === document.activeElement)));
    await input.pressSequentially("DISCOUNT");
    const said = () => find.getByRole("status").innerText();
    t.ok("words that are partly bold are found", /\/ 3$/.test(await said()), await said());
    const seen = () => page.evaluate(() => { const [r] = CSS.highlights.get("reynr-found-now") ?? []; const p = document.querySelector('[data-session-pane="s3"] .reynr-chat').getBoundingClientRect(); const b = r?.getBoundingClientRect(); return r && [r.toString(), b.top >= p.top && b.bottom <= p.bottom]; });
    await input.press("Shift+Enter");
    await page.waitForTimeout(900);
    t.ok("it is marked and comes into view, and stays", JSON.stringify(await seen()) === '["discount",true]', await seen());
    t.ok("the page is not changed for it", (await pane.locator("mark").count()) === 0);
    const first = await said();
    await input.press("Enter");
    t.ok("Enter goes on", (await said()) !== first, [first, await said()]);
    await find.getByRole("button", { name: "Load earlier messages too" }).click();
    t.ok("earlier messages are looked through once they are loaded", await until(async () => /\/ 4$/.test(await said())), await said());
    await input.fill("no such word");
    t.ok("it says when there is none", (await said()) === "None", await said());
    await input.press("Escape");
    t.ok("Esc closes it and gives the cursor back", await until(async () => (await find.count()) === 0 && (await pane.getByLabel(EN.box).evaluate((b) => b === document.activeElement))));
    t.ok("nothing stays marked", await page.evaluate(() => !CSS.highlights.has("reynr-found")));
    await page.keyboard.press(key);
    await input.fill("discount");
  }),
  test("chat-ended", { setup: `window.__demo.metas[2].status.status = "working";` }, async (t) => {
    await chat(t, EN, "working");
    const { page } = t;
    const pane = page.locator('[data-session-pane="s3"]');
    await pane.getByText("Fix the coupon.").waitFor();
    await pane.getByLabel(EN.box).fill("next thing");
    const end = () => page.evaluate(() => { window.__demo.emit("pty-status", { session_id: "s3", update: { status: "idle", message: null, source: "heuristic" } }); window.__demo.emit("pty-program", { session_id: "s3", command: null }); });
    await end();
    const card = pane.locator("[data-ended]");
    await card.waitFor();
    t.ok("it says that work was cut off", /ended while it was working/.test(await card.innerText()), await card.innerText());
    t.ok("the conversation stays", await pane.getByText("Fix the coupon.").isVisible());
    t.ok("nothing can be sent into the shell", await pane.getByLabel(EN.box).isDisabled());
    if (pictures) await page.screenshot({ path: join(pictures, "chat-ended-card.png") });
    await card.getByRole("button", { name: "Go on" }).click();
    const started = async () => (await t.calls("spawn_session")).filter((c) => c.sessionId === "s3");
    t.ok("the same task is started again", await until(async () => (await started()).length === 1), await started());
    t.ok("as the same agent", (await started())[0]?.command === "claude" && (await started())[0].args.includes("--resume"), await started());
    t.ok("what was written is still there", await until(async () => (await pane.getByLabel(EN.box).inputValue().catch(() => null)) === "next thing" || pane.locator("[data-ended]").count().then((n) => n === 0)));
    t.ok("the card is gone", await until(async () => (await card.count()) === 0));
  }),
  test("chat-keeps-keys", {}, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const inTerminal = () => page.evaluate(() => Boolean(document.activeElement?.closest(".xterm")));
    const box = page.locator('[data-session-pane="s3"] .reynr-composer textarea');
    await box.click();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Shift+Tab");
      ok("the covered terminal never gets the keyboard", !(await inTerminal()));
    }
    // The title above it is where a click used to go to the terminal.
    const title = await page.locator('[data-session-pane="s3"] .\\@container').first().boundingBox();
    await page.mouse.click(title.x + title.width * 0.45, title.y + title.height / 2);
    ok("a click on the title goes to the message box", await until(() => box.evaluate((b) => b === document.activeElement)));
    await page.locator('[data-session-pane="s3"]').getByRole("button", { name: "Terminal", exact: true }).click();
    ok("shown again, the terminal has it", await until(inTerminal));
  }),
  test("chat-keys", { setup: `window.__demo.metas[2].status.status = "working";` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("one");
    await box.press("Shift+Enter");
    await page.keyboard.type("two");
    await box.press("Alt+Enter");
    await page.keyboard.type("three");
    ok("Shift and Option break the line", (await box.inputValue()) === "one\ntwo\nthree", await box.inputValue());
    ok("and send nothing", (await t.calls("prompt_session")).length === 0);
    await box.press("Enter");
    const waits = page.getByText("Waiting", { exact: true });
    ok("Enter sends, and it waits", await until(async () => (await waits.count()) === 1));
    const keys = async () => (await t.calls("write_session")).map((a) => a.data).filter((d) => d === "\x1b[13;5u" || d === "\x18\x13").length;
    ok("without hurry", (await keys()) === 0);
    await t.button("Terminal").click();
    await page.waitForTimeout(300);
    await t.button("Chat").click();
    ok("still there after a look at the terminal", await until(async () => (await waits.count()) === 1));
    await box.press("Control+Enter");
    ok("Ctrl+Enter hurries what waits", await until(async () => (await keys()) === 1), await keys());
    await box.fill("four");
    await box.press("Control+Enter");
    ok("Ctrl+Enter sends at once", await until(async () => (await t.calls("prompt_session")).length === 2 && (await keys()) === 2), await keys());
    await t.button("Send now").click();
    ok("so does the button", await until(async () => (await keys()) === 3), await keys());
    await box.press("Meta+Enter");
    ok("nothing empty is sent", (await t.calls("prompt_session")).length === 2);
  }),

  // Leaving a chat for another project and coming back.
  // Opened, the chat is put back to its place a few times. A scroll of the reader at that moment counts.
  test("chat-place-scroll", { setup: `const m = structuredClone(window.__demo.metas[0]); m.session_id = "d1"; m.project_id = "p2"; m.cwd = "/Users/me/projects/docs"; window.__demo.metas.push(m); const base = ${LONG}; for (const b of base) b.reply = Array.from({ length: 40 }, (_, i) => "Line " + (i + 1)).join("\\n\\n"); window.__demo.talk = base;` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const at = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return Math.round(b.scrollHeight - b.scrollTop - b.clientHeight); });
    // The page is slow to scroll, as on a busy computer.
    await page.evaluate(() => window.addEventListener("wheel", () => { const end = performance.now() + 90; while (performance.now() < end); }, { passive: true }));
    // For the report when a scroll is lost, as it was only on the Mac of GitHub.
    await page.evaluate(() => {
      const seen = (window.__seen = []), note = (what) => { const b = document.querySelector(".reynr-chat"); seen.push([Math.round(performance.now()), what, b && Math.round(b.scrollTop)]); };
      addEventListener("wheel", (e) => note(`wheel ${e.deltaY} ${e.target.closest?.(".reynr-chat") ? "in" : e.target.className}`), { capture: true, passive: true });
      addEventListener("scroll", () => note("scroll"), true);
      addEventListener("click", () => note("click"), true);
    });
    const lost = [];
    for (const ms of [0, 40, 200, 260, 290, 1000, 1080, 1130, 1160, 1190]) {
      await page.locator(".reynr-chat").hover();
      await page.mouse.wheel(0, -1500);
      await page.waitForTimeout(700);
      const away = await at();
      await t.row("d1").click();
      await page.waitForTimeout(150);
      await t.row("s3").click();
      await page.locator(".reynr-chat").hover();
      await page.waitForTimeout(ms);
      await page.mouse.wheel(0, 99999);
      // A lost one never gets there. On the Mac of GitHub one came three seconds late, and did.
      if (!(await until(async () => (await at()) < 3, 12))) lost.push([ms, away, await at(), await page.evaluate(() => window.__seen.slice(-14))]);
      await page.mouse.wheel(0, 99999);
      await page.waitForTimeout(300);
    }
    ok("a scroll right after the chat was opened counts", lost.length === 0, lost);
  }),
  test("chat-place", { setup: `const m = structuredClone(window.__demo.metas[0]); m.session_id = "d1"; m.project_id = "p2"; m.cwd = "/Users/me/projects/docs"; window.__demo.metas.push(m); const base = ${LONG}; for (const b of base) b.reply = Array.from({ length: 40 }, (_, i) => "Line " + (i + 1)).join("\\n\\n"); window.__demo.talk = base;` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const top = () => page.evaluate(() => Math.round(document.querySelector(".reynr-chat")?.scrollTop ?? -1));
    await until(async () => (await top()) > 0);
    for (const [where, by] of [["further down the answer", 700], ["in an older answer", -2600]]) {
      await page.locator(".reynr-chat").hover();
      await page.mouse.wheel(0, by);
      await page.waitForTimeout(500);
      const before = await top();
      await t.row("d1").click();
      await page.waitForTimeout(500);
      await t.row("s3").click();
      ok(`comes back ${where}`, await until(async () => Math.abs((await top()) - before) < 4), { before, after: await top() });
    }
    // At the end, and the answer comes while another task is shown.
    await page.locator(".reynr-chat").hover();
    await page.mouse.wheel(0, 99999);
    const left = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return b.scrollHeight - b.scrollTop - b.clientHeight; });
    ok("was at the end", await until(async () => (await left()) < 3), await left());
    await page.waitForTimeout(500);
    for (const what of ["more of the answer", "a question with its answer"]) {
      await t.row("d1").click();
      await page.waitForTimeout(400);
      await page.evaluate((w) => {
        const last = window.__demo.talk.at(-1);
        if (w.startsWith("more")) window.__demo.talk = [...window.__demo.talk.slice(0, -1), { ...last, reply: last.reply + "\n\nOne more line" }];
        else window.__demo.talk = [...window.__demo.talk, { ...last, prompt: Array(9).fill("words").join("\n"), at: new Date().toISOString(), from: 900 }];
        window.__demo.status("s3", "done");
      }, what);
      await page.waitForTimeout(300);
      await t.row("s3").click();
      await page.waitForTimeout(2200);
      ok(`is at the end when ${what} came meanwhile`, (await left()) < 3, await left());
    }
    // Sent, left at once, and answered before the record was read again. Together they are taller than the page.
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const asked = Array(9).fill("again").join("\n");
    await box.fill(asked);
    await box.press("Enter");
    await until(async () => (await t.calls("prompt_session")).length === 1);
    await page.waitForTimeout(150);
    await t.row("d1").click();
    await page.evaluate(() => window.__demo.status("s3", "done"));
    await page.waitForTimeout(300);
    // The first reading after coming back is a moment late, as with a real record.
    await page.evaluate((prompt) => {
      const quick = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") await new Promise((d) => setTimeout(d, 250)); return quick(c, a, ...r); };
      window.__demo.talk = [...window.__demo.talk, { ...window.__demo.talk.at(-1), prompt, reply: Array(14).fill("A line of the answer").join("\n\n"), at: new Date().toISOString(), from: 1300 }];
    }, asked);
    await t.row("s3").click();
    await page.waitForTimeout(120);
    ok("what was sent waits there", /again/.test(await page.locator(".reynr-chat article").filter({ visible: true }).last().innerText()));
    await page.waitForTimeout(2200);
    ok("is at the end of the answer to what was just sent", (await left()) < 3, await left());
  }),

  // The question of the agent leaves little room: a turn that was in view as a whole keeps its start in view.
  test("chat-question-room", { setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__demo.talk = [{ prompt: "Earlier", reply: "words\\n\\n".repeat(30), at: new Date(1767000000000).toISOString(), ended: at, from: 0, tools: 0, steps: [], helpers: [] }]; window.__ask = (n) => { window.__demo.talk = [window.__demo.talk[0], { prompt: "Sort them", reply: "", at, ended: null, from: 1, tools: n, steps: Array.from({ length: n }, (_, i) => ({ kind: "other", label: "Tool", detail: "step " + (i + 1), failed: false, at, ended: null })), helpers: [] }]; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const see = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"), a = [...b.querySelectorAll("article")].pop(); return { height: b.clientHeight, turn: Math.round(a.getBoundingClientRect().height), top: Math.round(a.getBoundingClientRect().top - b.getBoundingClientRect().top), left: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight) }; });
    await page.evaluate(() => window.__ask(8));
    await page.getByText("8 tools").first().waitFor();
    await page.waitForTimeout(500);
    const before = await see();
    ok("the turn fits before the question", before.turn < before.height && before.left < 3, before);
    await page.evaluate(() => { window.__demo.status("s3", "blocked"); window.__demo.out("s3", "\x1b[2J\x1b[H" + "─".repeat(60) + "\r\n Bash command\r\n\r\n   curl --version > a.txt\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and always allow access to demo from this project\r\n   3. Yes, and switch to auto mode\r\n   4. No\r\n\r\n Esc to cancel · Tab to amend"); });
    await page.getByRole("alert").filter({ visible: true }).first().waitFor();
    await page.waitForTimeout(700);
    const asks = await see();
    ok("then there is less room than it needs", asks.height < asks.turn - 48, asks);
    ok("what was asked stays in view", asks.top >= -3, asks);
  }),

  // In a small window the question took all of the room, and nothing of the chat was left.
  test("chat-question-small", { setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__demo.talk = [{ prompt: "Earlier", reply: "words\\n\\n".repeat(30), at: new Date(1767000000000).toISOString(), ended: at, from: 0, tools: 0, steps: [], helpers: [] }]; window.__ask = (n) => { window.__demo.talk = [window.__demo.talk[0], { prompt: "Sort them", reply: "", at, ended: null, from: 1, tools: n, steps: Array.from({ length: n }, (_, i) => ({ kind: "other", label: "Tool", detail: "step " + (i + 1), failed: false, at, ended: null })), helpers: [] }]; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    for (const [width, height] of [[1280, 720], [1024, 680], [900, 560]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => { window.__demo.status("s3", "working"); window.__ask(1); window.__demo.out("s3", "\x1b[2J\x1b[H"); });
      await page.waitForTimeout(900);
      await page.evaluate(() => { window.__demo.status("s3", "blocked"); window.__demo.out("s3", "\x1b[2J\x1b[H" + "─".repeat(60) + "\r\n Bash command\r\n\r\n   curl --version > a.txt\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and always allow access to demo from this project\r\n   3. Yes, and switch to auto mode\r\n   4. No\r\n\r\n Esc to cancel · Tab to amend"); });
      const card = page.getByRole("alert").filter({ visible: true }).first();
      await card.waitFor();
      await page.waitForTimeout(700);
      const small = await page.evaluate(() => { const b = document.querySelector(".reynr-chat"), p = [...b.querySelectorAll("article")].pop().querySelector("p").getBoundingClientRect(), r = b.getBoundingClientRect(); return { height: b.clientHeight, top: Math.round(p.top - r.top), end: Math.round(r.bottom - p.bottom) }; });
      ok(`what was asked is in view at ${width} x ${height}`, small.height >= 90 && small.top >= 0 && small.end >= 0, small);
      const last = card.getByRole("button", { name: /No$/ });
      await last.scrollIntoViewIfNeeded();
      ok("and every choice can be reached", await last.evaluate((e) => { const b = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); }));
      await t.look(`${width}`);
    }
  }),

  // Faults that came back to people because no test looked at them.
  test("fork-name", { setup: `window.__demo.metas[2].title = "Claude Code"; window.__demo.talk = ${LONG}; const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, ...r) => { const got = await quick(c, ...r); if (c === "read_replies" && got) got.id = "3f1c2b7a-0d4e-4a57-9c11-5b8e2f6a7d90"; return got; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    await page.locator(".reynr-chat").getByText("Question 3").hover();
    const fork = page.getByRole("button", { name: "Fork from here" }).nth(1);
    ok("the words of the button are not marked with the message", (await fork.evaluate((e) => getComputedStyle(e).userSelect || getComputedStyle(e).webkitUserSelect)) === "none");
    await fork.click();
    const names = () => page.locator("aside [data-order^=s]").allInnerTexts();
    ok("a copy is told from the first by its name", await until(async () => (await names()).some((n) => n.includes("Claude Code (fork)"))), await names());
  }),

  // Hidden buttons were taken for missing ones.
  test("fork-shown", { setup: `window.__demo.talk = ${LONG}; const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, ...r) => { const got = await quick(c, ...r); if (c === "read_replies" && got) got.id = "3f1c2b7a-0d4e-4a57-9c11-5b8e2f6a7d90"; return got; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const asked = page.locator(".reynr-chat article");
    const forks = page.getByRole("button", { name: "Fork from here" });
    await page.mouse.move(2, 2);
    ok("every message has one without pointing at it", (await forks.count()) === (await asked.count()) && (await page.locator(".reynr-asked-actions").first().evaluate((e) => getComputedStyle(e).opacity)) === "1", [await forks.count(), await asked.count()]);
    await page.evaluate(() => window.__demo.status("s3", "working"));
    ok("while it works it says why it has to wait", await until(async () => (await forks.last().getAttribute("aria-disabled")) === "true" && /once the work is done/.test(await forks.last().getAttribute("title")), 5));
    const first = await asked.first().locator("p").first().innerText();
    await page.locator(".reynr-chat").evaluate((e) => (e.scrollTop = 0));
    await forks.first().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    ok("the first message starts an empty task with it in the box", await until(async () => (await page.locator("aside [data-order^=s]").allInnerTexts()).some((n) => n.includes("(fork)")) && (await box.inputValue().catch(() => "")) === first, 8), [first, await box.inputValue().catch(() => null)]);
  }),

  test("sent-pictures", { setup: `const at = new Date(1767000000000).toISOString(), turn = (prompt, from) => ({ prompt, reply: "Seen.", at, ended: at, from, tools: 0, steps: [], helpers: [] });
      window.__demo.talk = [turn('Two of them "/Users/a/my shot.png" /tmp/reynr-pasted/picture-0123456789ab.png', 0), turn("/tmp/gone.png", 100), turn("make /tmp/a.png like this", 200)];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const asked = page.locator(".reynr-chat article");
    ok("sent pictures are drawn", await until(async () => (await asked.nth(0).locator("img").count()) === 2 && (await asked.nth(0).locator("img").first().evaluate((i) => i.naturalWidth > 0)), 5));
    ok("their paths are not read out", !/my shot|picture-/.test(await asked.nth(0).innerText()), await asked.nth(0).innerText());
    const tall = (l) => l.evaluate((e) => Math.round(e.getBoundingClientRect().height));
    const gone = asked.nth(1).locator('[title="/tmp/gone.png"]');
    ok("one whose file is gone keeps its place", (await gone.innerText()).trim() === "Picture" && (await tall(gone)) === (await tall(asked.nth(0).locator("[title]:has(> img)").first())), [await gone.innerText(), await tall(gone), await tall(asked.nth(0).locator("[title]:has(> img)").first())]);
    ok("one inside a sentence stays there", /make\s+Picture\s+like this/.test(await asked.nth(2).locator("p").first().innerText()), await asked.nth(2).locator("p").first().innerText());
  }),

  test("large-picture", { setup: `const c = document.createElement("canvas"); c.width = 3000; c.height = 1000; const g = c.getContext("2d"); g.fillStyle = "#357"; g.fillRect(0, 0, 3000, 1000); g.fillStyle = "#fc5"; g.fillRect(0, 0, 600, 300); window.__demo.picture = c.toDataURL();
      const at = new Date(1767000000000).toISOString(); window.__demo.talk = [{ prompt: "Look /tmp/wide.png", reply: "Seen.", at, ended: at, from: 0, tools: 0, steps: [], helpers: [] }];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const view = page.getByRole("dialog", { name: "Large picture" });
    const img = view.locator("img");
    const press = (name) => view.getByRole("button", { name }).click();
    const size = () => img.evaluate((e) => { const b = e.getBoundingClientRect(), a = e.parentElement.parentElement; return { w: Math.round(b.width), h: Math.round(b.height), fits: a.scrollWidth <= a.clientWidth && a.scrollHeight <= a.clientHeight }; });
    await page.locator(".reynr-chat article").getByRole("button", { name: "View picture" }).click();
    ok("a sent picture opens large", await until(async () => (await img.count()) === 1 && (await size()).w > 500, 5));
    const first = await size();
    ok("all of it is seen, in its shape", first.fits && Math.abs(first.w / first.h - 3) < 0.05, first);
    await t.look("fit");
    await press("Turn right");
    const turned = await size();
    ok("turned it still fits", turned.fits && Math.abs(turned.h / turned.w - 3) < 0.05, turned);
    await t.look("turned");
    for (let i = 0; i < 3; i++) await press("Turn right");
    ok("four turns bring it back", JSON.stringify(await size()) === JSON.stringify(first), await size());
    await page.keyboard.press("+");
    await press("Larger (+)");
    const large = await size();
    ok("it gets larger, by key and button", large.w > first.w * 1.3 && !large.fits, large);
    const middle = await img.evaluate((e) => { const b = e.getBoundingClientRect(), a = e.parentElement.parentElement.getBoundingClientRect(); return Math.abs((b.left + b.right) / 2 - (a.left + a.right) / 2); });
    ok("around its middle", middle < 12, middle);
    const start = await img.evaluate((e) => { const a = e.parentElement.parentElement; a.scrollLeft = 0; return e.getBoundingClientRect().left - a.getBoundingClientRect().left; });
    ok("its edge can be reached", start >= 0 && start < 60, start);
    await t.look("zoomed");
    await press("Fit to window");
    ok("and fits again", (await size()).w === first.w);
    await press("Save original");
    await page.waitForTimeout(300);
    ok("nothing is saved without a place", (await t.calls("save_picture")).length === 0 && (await view.getByRole("status").innerText()) === "");
    await page.evaluate(() => (window.__demo.saveTo = "/Users/a/wide.png"));
    await press("Save original");
    ok("the original is saved there", await until(async () => (await t.calls("save_picture")).some((c) => c.path === "/tmp/wide.png" && c.to === "/Users/a/wide.png") && (await view.getByRole("status").innerText()) === "Saved"));
    const sent = (await t.calls("write_session")).length;
    await page.keyboard.press("Escape");
    ok("Esc closes it", await until(async () => (await view.count()) === 0));
    ok("and does not stop the agent", (await page.waitForTimeout(400), (await t.calls("write_session")).slice(sent).every((c) => c.data !== "\x1b")));
    // One that is not sent yet.
    const pane = page.locator('[data-session-pane="s3"]'), box = pane.getByLabel(EN.box), at = await box.boundingBox();
    await page.evaluate(([x, y]) => window.__demo.emit("tauri://drag-drop", { paths: ["/Users/a/b.jpg"], position: { x: x * devicePixelRatio, y: y * devicePixelRatio } }), [at.x + 20, at.y + 10]);
    await pane.getByRole("button", { name: "View picture 1", exact: true }).click();
    ok("one in the box opens too", await until(async () => (await img.count()) === 1 && (await size()).w > 500, 5));
    await page.mouse.click(5, 5);
    ok("a click beside it closes it", await until(async () => (await view.count()) === 0));
    ok("and one can write on", await until(() => box.evaluate((e) => e === document.activeElement)));
  }),

  // The observer of the page's size can come late on a busy computer.
  test("chat-opens-late", { setup: `const Real = ResizeObserver; window.ResizeObserver = class extends Real { constructor(cb) { super((...a) => setTimeout(() => cb(...a), 6000)); } }; const base = ${LONG}; for (const b of base) b.reply = Array.from({ length: 40 }, (_, i) => "Line " + (i + 1)).join("\\n\\n"); window.__demo.talk = base;` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    // What was changed is known a moment after the conversation is drawn, and makes the page longer.
    await page.evaluate(() => { const last = [...document.querySelectorAll(".reynr-chat article")].pop(); const more = document.createElement("div"); more.style.height = "180px"; last.append(more); });
    const left = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return Math.round(b.scrollHeight - b.scrollTop - b.clientHeight); });
    ok("it is at its end", await until(async () => (await left()) < 3, 3), await left());
  }),

  test("long-message", { setup: `window.__demo.talk = [{ prompt: Array.from({ length: 30 }, (_, i) => "Row " + (i + 1)).join("\\n"), reply: "Done.", at: new Date(1767000000000).toISOString(), ended: null, from: 0, tools: 0, steps: [], helpers: [] }];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const p = page.locator(".reynr-chat p", { hasText: "Row 1" }).first();
    const cut = () => p.evaluate((e) => e.scrollHeight - e.clientHeight);
    await page.locator(".reynr-chat").evaluate((e) => (e.scrollTop = 0));
    ok("a long one is short at first", (await cut()) > 100, await cut());
    await t.button("Show all").click();
    ok("and all of it can be read", await until(async () => (await cut()) < 2), await cut());
    ok("and made short again", await t.button("Show less").isVisible());
  }),

  test("bring-here", { setup: `window.__demo.screens.s3 = "❯ go\\r\\n⏺ Done\\r\\n${"─".repeat(40)}\\r\\n❯ \\r\\n${"─".repeat(40)}\\r\\n  ⏸ manual mode on\\r\\n";` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("/resume");
    await box.press("Enter");
    await page.waitForTimeout(700);
    const id = "17b3046e-8eb7-4c0a-9e8d-0d9a1c4f2b11";
    await page.evaluate(([rule, id]) => window.__demo.out("s3", `\x1b[2J\x1b[3J\x1b[H❯ go\r\n⏺ Done\r\n\r\n❯ /resume\r\n  ⎿  This session is from a different directory.\r\n\r\n     To resume, run:\r\n       cd /tmp/a\r\n       && claude --resume ${id}\r\n\r\n     (Command copied to clipboard)\r\n\r\n${rule}\r\n❯ \r\n${rule}\r\n  ⏸ manual mode on\r\n`), ["─".repeat(40), id]);
    const bring = page.getByRole("button", { name: "Bring it into a new task" }).filter({ visible: true });
    ok("a conversation of another folder can be brought here", await until(() => bring.isVisible(), 8));
    await t.look("bring");
    const before = (await t.calls("spawn_session")).length;
    await bring.click();
    await until(async () => (await t.calls("spawn_session")).length > before, 6);
    const spawned = (await t.calls("spawn_session")).slice(before)[0];
    ok("as a copy, in a task of its own", spawned?.command === "claude" && spawned.args.join(" ") === `--resume ${id} --fork-session` && spawned.sessionId !== "s3", spawned);
  }),

  test("next-mode", { setup: `window.__demo.screens.s3 = "❯ go\\r\\n⏺ Done\\r\\n${"─".repeat(40)}\\r\\n❯ \\r\\n${"─".repeat(40)}\\r\\n  ⏵⏵ auto mode on (shift+tab to cycle)\\r\\n";` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const keys = async () => (await t.calls("write_session")).filter((c) => c.sessionId === "s3" && c.data === "\x1b[Z").length;
    ok("the mode is shown", await until(() => page.locator('.reynr-composer button[title^="Mode:"]').isVisible()));
    await box.fill("half");
    await box.press("Shift+Tab");
    ok("Shift+Tab goes to the CLI once", await until(async () => (await keys()) === 1), await keys());
    ok("and the cursor and the text stay", await box.evaluate((e) => e === document.activeElement && e.value === "half"));
    await page.evaluate(() => { window.__demo.status("s3", "blocked"); window.__demo.out("s3", "\x1b[2J\x1b[H" + "─".repeat(60) + "\r\n Bash command\r\n\r\n   ls\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n Esc to cancel · Tab to amend"); });
    await page.getByRole("alert").filter({ visible: true }).first().waitFor();
    await box.focus();
    await page.keyboard.press("Shift+Tab");
    await page.waitForTimeout(300);
    ok("never into a question", (await keys()) === 1, await keys());
  }),

  test("cursor-stays", {}, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const at = () => box.evaluate((e) => [e.value, e.selectionStart]);
    await box.fill("fix the coupon");
    for (const place of [14, 7]) {
      await box.evaluate((e, n) => e.setSelectionRange(n, n), place);
      await t.row("s1").click();
      await page.waitForTimeout(300);
      await t.row("s3").click();
      await box.waitFor();
      await page.waitForTimeout(300);
      ok(`the cursor is where it was, at ${place}`, (await at()).join() === `fix the coupon,${place}`, await at());
    }
  }),

  test("text-size", { settings: { fontSize: 20 } }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const size = (l) => l.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    const sizes = [await size(page.locator(".reynr-chat p", { hasText: "Fix the coupon." }).first()), await size(page.locator(".reynr-prose").first()), await size(page.getByRole("textbox", { name: EN.box }).filter({ visible: true }))];
    ok("the chat follows the text size of the settings", sizes.every((n) => n > 20), sizes);
  }),

  // The line above a task stays one line however little room there is, and two panes keep a width that can be used.
  test("title-line", { width: 1500 }, async (t) => {
    const { page, ok } = t;
    const heads = () => page.evaluate(() => [...document.querySelectorAll("[data-session-pane]")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0).map((e) => { const h = e.firstElementChild; return { width: Math.round(e.getBoundingClientRect().width), high: Math.round(h.getBoundingClientRect().height), hand: Boolean(h.querySelector('[aria-label="Hand over to another task"]')?.checkVisibility()) }; }));
    await t.row("s3").click();
    await page.waitForTimeout(400);
    const [wide] = await heads();
    ok("Korean words are not cut in two", (await page.evaluate(() => getComputedStyle(document.body).wordBreak)) === "keep-all");
    const alone = [];
    for (let width = 1400; width >= 700; width -= 50) {
      await page.setViewportSize({ width, height: 780 });
      await page.waitForTimeout(60);
      alone.push(...(await heads()));
    }
    ok("one line in a narrow window", alone.every((h) => h.high <= wide.high), alone.filter((h) => h.high > wide.high));
    const between = alone.filter((h) => h.width > 365 && h.width < 435);
    ok("alone, a button stays that a split would hide", between.length > 0 && between.every((h) => h.hand), between);
    await page.setViewportSize({ width: 1500, height: 780 });
    await t.row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open on the right" }).click();
    ok("two are shown", await until(async () => (await heads()).length === 2), await heads());
    // With much room the smallest share of a pane is wider than its smallest width.
    const room = () => page.locator("main").first().evaluate((e) => (getComputedStyle(e).flexDirection === "row" ? e.clientWidth : 0));
    for (let width = 1500; width > 900 && (await room()) > 700; width -= 40) {
      await page.setViewportSize({ width, height: 780 });
      await page.waitForTimeout(80);
    }
    ok("still side by side, with little room", (await room()) > 560, await room());
    const line = page.locator("main > [role=separator]");
    for (const to of [0.02, 0.98]) {
      const area = await page.locator("main").first().boundingBox(), from = await line.boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(area.x + area.width * to, from.y + from.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(200);
      const two = await heads(), at = await line.boundingBox();
      ok(`dragged to ${to}, each is wide enough and has one line`, two.every((h) => h.width >= 238 && h.high <= wide.high), two);
      const edge = to < 0.5 ? at.x - area.x : area.x + area.width - at.x - at.width;
      ok(`and the line stops with the pane at ${to}`, edge > 225 && edge < 260, edge);
    }
  }),

  test("hidden-link", { setup: `window.__asked = 0; window.confirm = () => (window.__asked++, false); window.open = () => (window.__asked++, null); window.__demo.screens.s3 = "\\r\\n  \\x1b]8;;https://shop.example.com/pay\\x1b\\\\see the page\\x1b]8;;\\x1b\\\\\\r\\n";` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const screen = page.locator(".xterm-screen").filter({ visible: true }).first();
    await screen.waitFor();
    await page.waitForTimeout(500);
    const box = await screen.boundingBox();
    const size = (await t.calls("resize_session")).filter((a) => a.sessionId === "s3").at(-1);
    const [x, y] = [box.x + (6.5 * box.width) / size.cols, box.y + (1.5 * box.height) / size.rows];
    await page.mouse.move(x - 3, y);
    await page.mouse.move(x, y);
    await page.waitForTimeout(300);
    ok("its address is shown", (await page.locator('[title="https://shop.example.com/pay"]').count()) > 0);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(250);
    const rows = (await page.getByRole("menuitem").allInnerTexts()).map((r) => r.trim()).join("|");
    ok("and it opens with the menu of the app", rows === "Open in browser|Copy address", rows);
    ok("not with a question of the browser", (await page.evaluate(() => window.__asked)) === 0);
  }),

  // The program must know the size of the window it draws for, also when that changes while it starts.
  test("size-at-start", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__log = []; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "spawn_session") { const id = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; window.__sid = id; await new Promise((go) => setTimeout(go, 1500)); window.__log.push("started"); return null; } if (c === "resize_session" && a.sessionId === window.__sid) window.__log.push(a.cols + "x" + a.rows); return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    await until(() => page.evaluate(() => Boolean(window.__sid)));
    await page.setViewportSize({ width: 1000, height: 600 });
    const log = () => page.evaluate(() => window.__log);
    await until(async () => (await log()).includes("started"));
    await page.waitForTimeout(600);
    const all = await log();
    ok("it is told the new size once it runs", /^\d+x\d+$/.test(all.slice(all.indexOf("started") + 1).at(-1) ?? ""), all);
  }),

  // On a slow computer the page can grow after the reader scrolled up but before the app is told of it.
  test("waits-after-restart", { setup: `window.__demo.metas[2].status.status = "working"; window.__demo.talk = [{ prompt: "Long work", reply: "", at: new Date(1767000000000).toISOString(), ended: null, from: 1, tools: 0, steps: [], helpers: [] }]; if (!localStorage.getItem("reynr.sentWaiting.v1")) localStorage.setItem("reynr.sentWaiting.v1", JSON.stringify([["s3", [{ text: "also the tests", after: new Date(1767000000000).toISOString(), waiting: true, at: Date.now() }]]]));` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const talk = page.locator(".reynr-chat").filter({ visible: true });
    ok("a message that waits is shown after the app was closed", await until(() => talk.getByText("also the tests").isVisible()));
    await page.evaluate(() => window.__demo.talk.push({ prompt: "also the tests", reply: "Done.", at: new Date(1767000009000).toISOString(), ended: null, from: 9, tools: 0, steps: [], helpers: [] }));
    ok("and once when it was taken up", await until(async () => (await talk.getByText("Done.").isVisible()) && (await talk.getByText("also the tests").count()) === 1));
    ok("and no longer kept", await until(() => page.evaluate(() => localStorage.getItem("reynr.sentWaiting.v1") === null)));
  }),
  test("chat-works-on", { setup: `window.__demo.metas[2].status.status = "working"; const T = (s) => new Date(1767000000000 + s * 1000).toISOString(); const step = (l, s) => ({ kind: "run", label: l, detail: null, at: T(s), ended: T(s + 1), failed: false }); const whole = { prompt: "Why do they differ?", reply: "The **first answer** in full.", at: T(0), ended: T(20), from: 1, tools: 1, steps: [step("looked", 1)], helpers: [], earlier: [] }; const { prompt, helpers, from, earlier, ...first } = whole; window.__demo.talk = [whole]; window.__on = (reply, n) => { window.__demo.talk = [{ ...whole, reply, tools: n, ended: T(30 + n), since: T(30), steps: Array.from({ length: n }, (_, i) => step("later " + i, 30 + i)), earlier: [first] }]; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const talk = page.locator(".reynr-chat").filter({ visible: true });
    const answer = talk.locator(".reynr-prose", { hasText: "first answer" });
    ok("the answer is there", await until(() => answer.isVisible()));
    await page.evaluate(() => { window.__on("", 3); window.__demo.metas[2].status.status = "working"; });
    ok("it stays when the agent works on", (await until(() => talk.getByText("later 2").isVisible())) && (await answer.isVisible()));
    ok("whole, with its own steps closed above it", (await answer.locator("strong").count()) === 1 && (await talk.getByText("looked", { exact: true }).count()) === 0);
    const [y, z] = [await answer.boundingBox(), await talk.getByText("later 0").boundingBox()];
    ok("and what it does now is below it", y.y < z.y);
    await page.evaluate(() => { window.__on("The second answer.", 3); window.__demo.metas[2].status.status = "done"; });
    ok("both answers are there at the end", (await until(() => talk.getByText("The second answer.").isVisible())) && (await answer.isVisible()));
    await talk.locator("[data-part]").first().hover();
    await talk.locator("[data-part]").first().getByRole("button", { name: "Pin to the top" }).click();
    ok("the first one can be pinned by itself", await until(async () => (await talk.locator('[data-part] button[aria-pressed="true"]').count()) === 1));
  }),
  // What the agent says between two steps is read like an answer, not looked for in the closed list of steps.
  test("chat-said", { setup: `const T = (s) => new Date(1767000000000 + s * 1000).toISOString(); const step = (l, s) => ({ kind: "run", label: l, detail: null, at: T(s), ended: T(s + 1), failed: false }); window.__demo.metas[2].status.status = "working"; window.__demo.talk = [{ prompt: "Is it public?", reply: "All of it is done.", at: T(0), since: T(20), ended: T(30), from: 1, tools: 1, steps: [step("ran again", 21)], helpers: [], earlier: [{ remark: true, reply: "I will look at the page itself.", at: T(0), ended: T(1), tools: 0, steps: [] }, { remark: true, reply: "Not yet. It is written, but not public.", at: T(1), ended: T(20), tools: 1, steps: [step("looked", 2)] }] }];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const talk = page.locator(".reynr-chat").filter({ visible: true });
    ok("all that was said is there, in its order", await until(async () => (await talk.locator(".reynr-prose").allInnerTexts()).map((x) => x.trim()).join(" | ") === "I will look at the page itself. | Not yet. It is written, but not public. | All of it is done."), await talk.locator(".reynr-prose").allInnerTexts());
    ok("the steps between are closed", (await talk.getByText("looked", { exact: true }).count()) === 0);
    ok("only the answer has buttons", (await talk.getByRole("button", { name: "Copy answer" }).count()) === 1);
  }),
  test("chat-late-scroll", { setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__grow = (n) => { window.__demo.talk = [{ prompt: "Sort them", reply: "", at, ended: null, from: 1, tools: n, steps: Array.from({ length: n }, (_, i) => ({ kind: "other", label: "Tool", detail: "step " + (i + 1), failed: false, at, ended: null })), helpers: [] }]; }; __grow(60);
    window.addEventListener("scroll", (e) => { if (!window.__late || e.late) return; e.stopImmediatePropagation(); const to = e.target; setTimeout(() => to.dispatchEvent(Object.assign(new Event("scroll"), { late: true })), 300); }, true);` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const top = () => page.evaluate(() => Math.round(document.querySelector(".reynr-chat").scrollTop));
    const left = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return Math.round(b.scrollHeight - b.scrollTop - b.clientHeight); });
    ok("starts at the end", await until(async () => (await left()) < 3 && (await top()) > 600), { left: await left(), top: await top() });
    await page.locator(".reynr-chat").hover();
    await page.evaluate(() => (window.__late = true));
    await page.mouse.wheel(0, -500);
    await until(async () => (await left()) > 400);
    const before = await top();
    // Something in the page grows in the same moment.
    await page.evaluate(() => { const e = document.createElement("div"); e.style.height = "40px"; document.querySelector(".reynr-chat").firstElementChild.append(e); });
    await page.waitForTimeout(700);
    ok("the reader stays where they went", Math.abs((await top()) - before) < 3, { before, after: await top() });
    await page.evaluate(() => (window.__late = false));
    await page.evaluate(() => window.__grow(66));
    await page.waitForTimeout(2200);
    ok("also when more steps come", Math.abs((await top()) - before) < 3, { before, after: await top() });
    // The page stands still for longer than a scroll takes, and then grows at once.
    await page.evaluate(() => { const b = document.querySelector(".reynr-chat"); b.scrollTop = b.scrollHeight; });
    await page.mouse.wheel(0, 9999);
    ok("goes to the end again", await until(async () => (await left()) < 3), await left());
    await page.evaluate(() => {
      window.addEventListener("wheel", () => {
        const until = Date.now() + 900;
        while (Date.now() < until);
        const e = document.createElement("div");
        e.style.height = "40px";
        document.querySelector(".reynr-chat").firstElementChild.append(e);
      }, { once: true });
    });
    await page.mouse.wheel(0, -500);
    await page.waitForTimeout(2200);
    ok("a scroll counts also after the page stood still", (await left()) > 400, await left());
  }),

  // The changed files of earlier answers come in later and must not push away what is being read.
  // Long questions also get a "Show all" line then, and code its colors.
  ...[["done", 1, 1], ["working", 1, 1], ["long", 14, 30]].map(([name, lines, parts, status = name === "long" ? "done" : name]) =>
    test(`chat-place-changes-${name}`, { setup: `const LINES = ${lines}, PARTS = ${parts}; window.__demo.metas[2].status.status = "${status}"; const m = structuredClone(window.__demo.metas[0]); m.session_id = "d1"; m.project_id = "p2"; m.cwd = "/Users/me/projects/docs"; window.__demo.metas.push(m);
      const D = window.__demo, now = Date.now(), base = D.turns[0]; D.turns = []; D.talk = [];
      for (let i = 0; i < 6; i++) { const from = now - (60 - i * 8) * 6e4, to = from + 6e4;
        D.turns.unshift({ ...structuredClone(base), id: "x" + i, commit: "x" + i, ref_name: "refs/reynr/turns/x" + i, created_at: Math.floor(to / 1000), turn: { ...base.turn, session: "s3", started_ms: from, ended_ms: to } });
        D.talk.push({ prompt: "Question " + (i + 1) + "\\nanother line".repeat(LINES), reply: Array(PARTS).fill("Answer " + (i + 1)).join("\\n\\n") + (PARTS > 1 ? "\\n\\n~~~ts\\n" + Array(20).fill("const a = 1;").join("\\n") + "\\n~~~" : ""), at: new Date(from).toISOString(), ended: new Date(to).toISOString(), tools: 0, steps: [], helpers: [], from: i * 100 }); }
      const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, ...a) => { if (/checkpoint/.test(c)) await new Promise((r) => setTimeout(r, 250)); return quick(c, ...a); };` }, async (t) => {
      const { page, ok } = t;
      await chat(t, EN, "working");
      const at = () => page.evaluate(() => {
        const box = document.querySelector(".reynr-chat");
        if (!box) return null;
        const y = box.getBoundingClientRect().top;
        return { left: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight), y: Math.round([...box.querySelectorAll("article")].pop().getBoundingClientRect().top - y), files: box.querySelectorAll("article section").length };
      });
      const settled = async () => { await until(async () => ((await at())?.files ?? 0) >= 5); await page.waitForTimeout(400); await painted(page); return at(); };
      const first = await settled();
      ok("the files are listed", first.files >= 5, first);
      ok("opens at the end", first.left < 2, first);
      for (const by of [0, 9000, -500]) {
        if (by) { await page.locator(".reynr-chat").hover(); await page.mouse.wheel(0, by); await page.waitForTimeout(500); }
        const before = await at();
        await t.row("d1").click();
        await page.waitForTimeout(500);
        await t.row("s3").click();
        const after = await settled();
        if (by === 9000) {
          // Right after coming back, something is sent: that is shown then, not the place from before.
          await t.row("d1").click();
          await t.row("s3").click();
          const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
          await box.fill("a\nb\nc\nd");
          await box.press("Enter");
          await page.waitForTimeout(700);
          const seen = await page.evaluate(() => { const b = document.querySelector(".reynr-chat").getBoundingClientRect(); const l = [...document.querySelectorAll(".reynr-chat article")].pop().getBoundingClientRect(); return { top: Math.round(l.top - b.top), view: Math.round(b.height), sent: document.querySelectorAll(".reynr-chat article:not([data-from])").length }; });
          ok("what is sent then comes into view", seen.sent === 1 && seen.top >= -4 && seen.top < seen.view - 20, seen);
          await page.waitForTimeout(8500);
        }
        ok(`comes back to the same place (${by})`, Math.abs(after.y - before.y) < 4 && (by === -500 || after.left < 2), { before, after });
      }
    })
  ),

  // Addresses and paths open a menu where they were pressed, in the chat and in the terminal.
  test("places", { setup: `window.__demo.found = { "src/cart.ts": { path: "/Users/me/projects/shop/src/cart.ts", inside: "src/cart.ts", is_dir: false }, "/Users/me/shots": { path: "/Users/me/shots", inside: null, is_dir: true } }; window.__demo.talk = [{ prompt: "Fix it", reply: "Changed \`src/cart.ts:2\` on \`feat/v1.2\`.\\n\\nPictures: /Users/me/shots\\n\\nhttps://shop.example.com/checkout", at: new Date().toISOString(), ended: new Date().toISOString(), from: 0, tools: 0, steps: [], helpers: [] }]; window.__demo.screens.s3 = "\\r\\n  see src/cart.ts:2 now\\r\\n  https://shop.example.com/checkout\\r\\n";` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const rows = async () => (await page.getByRole("menuitem").allInnerTexts()).map((r) => r.trim()).join("|");
    const file = /^Open in Reynr\|(Reveal in Finder|Show in File Explorer)\|Copy path$/;
    const screen = page.locator(".xterm-screen").filter({ visible: true }).first();
    await screen.waitFor();
    await page.waitForTimeout(500);
    const pressIn = async (text) => {
      const at = await page.evaluate((x) => { const l = window.__demo.screens.s3.split("\r\n"); const y = l.findIndex((r) => r.includes(x)); return { y, x: l[y].indexOf(x) }; }, text);
      const box = await screen.boundingBox();
      const size = await page.evaluate(() => window.__demo.calls.filter(([n, a]) => n === "resize_session" && a.sessionId === "s3").at(-1)[1]);
      const [x, y] = [box.x + ((at.x + 2.5) * box.width) / size.cols, box.y + ((at.y + 0.5) * box.height) / size.rows];
      await page.mouse.move(x - 3, y);
      await page.mouse.move(x, y);
      await page.waitForTimeout(250);
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(200);
      const seen = await rows();
      ok("Esc goes to the menu, not to the agent", await page.evaluate(() => Boolean(document.activeElement?.closest("[role=menu]"))));
      await page.keyboard.press("Escape");
      return seen;
    };
    const path = await pressIn("src/cart.ts");
    ok("a path in the terminal", file.test(path), path);
    const link = await pressIn("https://");
    ok("an address in the terminal", link === "Open in browser|Copy address", link);
    await t.button("Chat").click();
    await page.locator(".reynr-place").first().waitFor();
    const named = await page.locator(".reynr-place").allInnerTexts();
    ok("only what exists can be pressed", named.join() === "src/cart.ts:2,/Users/me/shots", named);
    await page.locator(".reynr-prose a").last().click();
    await page.waitForTimeout(150);
    ok("an address in the chat", (await rows()) === "Open in browser|Copy address", await rows());
    await page.keyboard.press("Escape");
    await page.locator(".reynr-place").last().click();
    await page.waitForTimeout(150);
    ok("a folder elsewhere", /^(Reveal in Finder|Show in File Explorer)\|Copy path$/.test(await rows()), await rows());
    await page.keyboard.press("Escape");
    await page.locator(".reynr-place").first().click();
    await page.waitForTimeout(150);
    ok("a file of the project", file.test(await rows()), await rows());
    await page.getByRole("menuitem", { name: "Open in Reynr" }).click();
    ok("opens in a tab", await until(async () => (await t.calls("read_project_file")).some((a) => a.relPath === "src/cart.ts")), await t.calls("read_project_file"));
  }),

  // A quick question belongs to no project, and its files open all the same.
  test("places-quick", { setup: `const q = structuredClone(window.__demo.metas[2]); q.session_id = "q1"; q.project_id = "__kitdeck_quick_chat__"; q.title = "Quick one"; q.status.status = "done"; window.__demo.metas.push(q); window.__demo.found = { "src/cart.ts": { path: "/Users/me/projects/shop/src/cart.ts", inside: "src/cart.ts", is_dir: false }, "/Users/me/shots": { path: "/Users/me/shots", inside: null, is_dir: true } }; window.__demo.talk = [{ prompt: "Fix it", reply: "See \`src/cart.ts\`.", at: "2026-09-23T10:10:00Z", from: 0, steps: [], more_steps: 0 }];` }, async (t) => {
    const { page, ok } = t;
    await t.row("q1").click();
    await t.button("Chat").click();
    await page.locator(".reynr-place").filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: "Open in Reynr" }).click();
    ok("opens the file", await until(async () => (await t.calls("read_project_file")).some((a) => a.relPath === "src/cart.ts")), await t.calls("read_project_file"));
    ok("in a tab that is shown", await until(async () => (await page.locator(".cm-content").filter({ visible: true }).count()) === 1));
    ok("with a way back", await page.getByRole("tab", { name: /cart\.ts/ }).or(page.getByText("cart.ts")).filter({ visible: true }).first().isVisible());
    if (pictures) await page.screenshot({ path: join(pictures, "places-quick.png") });
  }),

  // A document opens in Reynr by its name alone, and also when it is not in the project.
  test("places-documents", { setup: `const at = (path, inside) => ({ path, inside, is_dir: false }); window.__demo.found = { "README.md": at("/Users/me/projects/shop/README.md", "README.md"), "/tmp/out/report.md": at("/tmp/out/report.md", null), "/tmp/out/run.sh": at("/tmp/out/run.sh", null), "next.md": at("/tmp/out/next.md", "next.md") };
    window.__demo.outside = { "/tmp/out/report.md": "# Report\\n\\nGo on in [the next one](next.md#part).", "/tmp/out/next.md": "# Next one" };
    window.__demo.screens.s3 = "\\r\\n  See README.md for more"; window.__demo.talk = [{ prompt: "Write it", reply: "See README.md, [the report](/tmp/out/report.md), \`/tmp/out/run.sh\` and MISSING.md.", at: "2026-09-23T10:10:00Z", from: 0, steps: [], more_steps: 0 }];` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    const place = (name) => page.locator(".reynr-place").filter({ hasText: name, visible: true }).first();
    const rows = async () => (await page.getByRole("menuitem").allInnerTexts()).map((r) => r.trim()).join("|");
    const shown = page.locator("[data-outside-document]").filter({ visible: true });
    await place("README.md").waitFor();
    ok("only what exists can be pressed", (await page.locator(".reynr-place").filter({ visible: true }).allInnerTexts()).join() === "README.md,the report,/tmp/out/run.sh");
    await place("run.sh").click();
    await page.waitForTimeout(150);
    ok("a program elsewhere does not open", !(await rows()).includes("Open in Reynr") && (await rows()).includes("Copy path"), await rows());
    await page.keyboard.press("Escape");
    await place("the report").click();
    await page.getByRole("menuitem", { name: "Open in Reynr" }).click();
    ok("a document elsewhere is shown", await until(() => shown.getByRole("heading", { name: "Report" }).isVisible()));
    ok("only to be read", (await shown.getByText("read-only").isVisible()) && (await shown.locator(".cm-content, textarea, input").count()) === 0);
    if (pictures) await page.screenshot({ path: join(pictures, "places-documents.png") });
    await shown.locator(".reynr-place").click();
    await page.getByRole("menuitem", { name: "Open in Reynr" }).click();
    ok("its link leads on", await until(() => shown.getByRole("heading", { name: "Next one" }).isVisible()));
    ok("nothing is read as a file of the project, or written", (await t.calls("read_project_file")).length === 0 && (await t.calls("write_project_file")).length === 0);
    await page.evaluate(() => (window.__demo.outside["/tmp/out/next.md"] = "# Changed"));
    ok("what an agent changes is seen", await until(() => shown.getByRole("heading", { name: "Changed" }).isVisible(), 6));
    await page.evaluate(() => delete window.__demo.outside["/tmp/out/next.md"]);
    ok("one that is gone says so", await until(() => shown.getByRole("alert").isVisible(), 6), await shown.innerText());
  }),
  test("places-document-of-project", { setup: `window.__demo.found = { "README.md": { path: "/Users/me/projects/shop/README.md", inside: "README.md", is_dir: false } }; window.__demo.talk = [{ prompt: "Write it", reply: "See README.md.", at: "2026-09-23T10:10:00Z", from: 0, steps: [], more_steps: 0 }];` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    await page.locator(".reynr-place").filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: "Open in Reynr" }).click();
    ok("opens in the project's own tab", await until(async () => (await t.calls("read_project_file")).some((a) => a.relPath === "README.md")));
    ok("where it can be edited", await until(() => page.getByRole("button", { name: "Edit", exact: true }).filter({ visible: true }).isVisible()));
  }),
  // A project folder that was moved: an agent must not start in the home folder instead.
  test("folder-missing", { setup: `window.__demo.gone = []` }, async (t) => {
    const { page, ok } = t;
    const notice = page.locator("[data-folder-missing]");
    const shop = page.locator('[data-project="p1"]');
    await t.row("s3").click();
    ok("nothing to say while it is there", (await notice.count()) === 0);
    await page.evaluate(() => (window.__demo.gone = ["/Users/me/projects/shop"]));
    ok("is noticed without doing anything", await until(() => notice.isVisible(), 8));
    ok("in the list too", await shop.getByText("Folder is missing").isVisible());
    ok("says where it was", (await notice.innerText()).includes("/Users/me/projects/shop"));
    await t.look("notice");
    const before = (await t.calls("spawn_session")).length;
    await shop.getByRole("button", { name: /New task/i }).first().click();
    await page.waitForTimeout(300);
    ok("no window for a new task", (await page.locator(".reynr-overlay").count()) === 0);
    ok("nothing is started", (await t.calls("spawn_session")).length === before);
    const find = notice.getByRole("button", { name: "Find the folder…" });
    await find.click();
    await page.waitForTimeout(200);
    ok("choosing nothing changes nothing", await notice.isVisible());
    await page.evaluate(() => (window.__demo.pick = "/Users/me/projects/docs"));
    await find.click();
    ok("a folder that is listed is not taken", await until(() => page.getByText("This folder is in the list already").isVisible()));
    await page.evaluate(() => (window.__demo.pick = "/Users/me/work/store"));
    await find.click();
    ok("goes once it was found", await until(async () => (await notice.count()) === 0));
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("reynr.projects.v1")).find((p) => p.id === "p1"));
    ok("is the same project in the new place", saved.path === "/Users/me/work/store" && saved.name === "store", saved);
    ok("its tasks are still there", await t.row("s3").isVisible());
    ok("its workspaces are told", (await t.calls("git_repair_worktrees"))[0]?.projectDir === "/Users/me/work/store");
  }),
  // It may go between two looks, just before a task is started.
  test("folder-missing-start", { setup: `window.__demo.gone = []` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.locator('[data-project="p1"]').getByRole("button", { name: /New task/i }).first().click();
    const overlay = page.locator(".reynr-overlay");
    await overlay.waitFor();
    const before = (await t.calls("spawn_session")).length;
    await page.evaluate(() => (window.__demo.gone = ["/Users/me/projects/shop"]));
    await page.keyboard.press("Enter");
    ok("says so", await until(() => page.locator("[data-folder-missing]").isVisible(), 8));
    ok("nothing is started", (await t.calls("spawn_session")).length === before);
  }),
  // A project begins with a repository that is not on this computer yet.
  test("clone", {}, async (t) => {
    const { page, ok } = t;
    const openDialog = async () => {
      await page.getByRole("button", { name: "Add project folder", exact: true }).click();
      await page.getByRole("menuitem", { name: "Get from GitHub…" }).click();
    };
    const dialog = page.getByRole("dialog", { name: "Get from GitHub" });
    const address = dialog.getByLabel("Repository address"), name = dialog.getByLabel("Folder name");
    const get = dialog.getByRole("button", { name: "Get", exact: true });
    await openDialog();
    ok("the keyboard is in the address", await address.evaluate((e) => e === document.activeElement));
    ok("it goes beside the open project", (await dialog.locator("[data-clone-into]").innerText()) === "/Users/me/projects");
    ok("nothing to get yet", await get.isDisabled());
    await address.fill("my app");
    ok("says what is no address", (await dialog.getByText("not the address of a repository").isVisible()) && (await get.isDisabled()));
    await address.fill("https://github.com/acme/tools/tree/main/docs");
    ok("names the folder", (await name.inputValue()) === "tools");
    if (pictures) await page.screenshot({ path: join(pictures, "clone.png") });
    await address.press("Enter");
    ok("shows how far it is", await until(() => dialog.getByText("Receiving 45%").isVisible()));
    const [call] = await t.calls("clone_repository");
    ok("gets what was entered", call.url === "https://github.com/acme/tools" && call.parent === "/Users/me/projects" && call.name === "tools", call);
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 400);
    ok("does not close while it works", await dialog.isVisible());
    await dialog.getByRole("button", { name: "Cancel" }).click();
    ok("can be stopped, and tried again", await until(async () => (await get.isEnabled()) && (await dialog.getByRole("alert").count()) === 0));
    await get.click();
    await dialog.getByText("Receiving 45%").waitFor();
    await page.evaluate(() => window.__demo.endClone("reynr:clone-no-access"));
    ok("says why it failed", await until(() => dialog.getByRole("alert").filter({ hasText: "gh auth login" }).isVisible()));
    if (pictures) await page.screenshot({ path: join(pictures, "clone-failed.png") });
    await name.fill("my tools");
    ok("the reason goes once something changes", (await dialog.getByRole("alert").count()) === 0);
    await get.click();
    await dialog.getByText("Receiving 45%").waitFor();
    await page.evaluate(() => window.__demo.endClone(null));
    ok("closes when it is there", await until(async () => (await dialog.count()) === 0));
    ok("is a project now", await until(() => page.evaluate(() => JSON.parse(localStorage.getItem("reynr.projects.v1")).some((p) => p.name === "my tools" && p.path === "/Users/me/projects/my tools"))));
    ok("and a task can be started in it", await until(() => page.locator(".reynr-overlay").filter({ hasText: "my tools" }).isVisible()), await page.locator(".reynr-overlay").allInnerTexts());
    await page.keyboard.press("Escape");
    await openDialog();
    await page.keyboard.press("Escape");
    ok("Esc closes it", await until(async () => (await dialog.count()) === 0));
  }),

  // A busy computer stops the page for a moment. That is not the end of the list.
  test("slash-stalls", { setup: `const line = "─".repeat(60), all = Array.from({ length: 30 }, (_, i) => "cmd-" + (i + 1)).concat("model", "compact"); let text = "", at = 0;
    const draw = () => { const q = text.slice(1), list = text.startsWith("/") ? all.filter((c) => c.startsWith(q)) : []; at = Math.min(at, Math.max(0, list.length - 1)); const from = Math.max(0, Math.min(at - 4, list.length - 8)); const left = list.length - from - 8;
      return "\\x1b[2J\\x1b[H\\r\\n" + line + "\\r\\n❯ " + (text || "\\x1b[2mTry it\\x1b[0m") + "\\r\\n" + line + "\\r\\n" + list.slice(from, from + 8).map((c, i) => (from + i === at ? "  ❯ /" : "    /") + c.padEnd(20) + "About " + c).join("\\r\\n") + (left > 0 ? "\\r\\n    ↓ " + left + " more" : ""); };
    window.__demo.screens.s3 = draw(); window.__typed = () => text; window.__keys = "";
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys += a.data; if (a.data === "\\x1b") return null; for (const k of a.data.match(/\\x1b[[O]./g) ? a.data.match(/\\x1b[[O]./g) : a.data) { if (k.length > 1) at += /B/.test(k) ? 1 : 0; else { text = k === "\\x7f" ? text.slice(0, -1) : text + k; at = 0; } } setTimeout(() => window.__demo.out("s3", draw()), 20); if (a.data.includes("B")) for (const end = Date.now() + 750; Date.now() < end; ); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const options = async () => (await page.getByRole("option").allInnerTexts()).map((o) => o.trim().split("\n")[0]);
    await box.click();
    await box.press("/");
    ok("lists what the CLI lists", await until(async () => (await options())[0] === "/cmd-1"), await options());
    for (let i = 0; i < 25; i++) { await box.press("ArrowDown"); await page.waitForTimeout(40); }
    ok("goes on to the last one though the page stands still now and then", await until(async () => { await box.press("ArrowDown"); return (await options()).length === 32; }, 8), await options());
  }),

  // Going for more must not begin before the list for the new letters was read, or it is never read.
  // The list of a shorter word is still shown until the CLI has drawn the next one.
  test("slash-choice-stays", { setup: `const line = "─".repeat(60), all = ["add", "model", "mobile"]; let text = "";
    const draw = () => { const list = text.startsWith("/") ? all.filter((c) => c.startsWith(text.slice(1))) : [];
      return "\\x1b[2J\\x1b[H\\r\\n" + line + "\\r\\n❯ " + (text || "\\x1b[2mTry it\\x1b[0m") + "\\r\\n" + line + "\\r\\n" + (text && !list.length ? "  No commands match" : list.map((c, i) => (i ? "    /" : "  ❯ /") + c.padEnd(20) + "About " + c).join("\\r\\n")); };
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { for (const k of a.data.replace(/\\x1b(?:[[O][?\\d;]*[A-Za-z])?/g, "")) text = k === "\\x7f" ? text.slice(0, -1) : text + k; const now = draw(); const show = () => window.__demo.out("s3", now); if (window.__late) window.__late.push(show); else setTimeout(show, 60); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const options = async () => (await page.getByRole("option").allInnerTexts()).map((o) => o.trim().split("\n")[0]).join();
    await box.click();
    await box.pressSequentially("/");
    await until(async () => (await options()) === "/add,/model,/mobile", 5);
    // The CLI draws the next list only after the key was pressed, however slow the computer is.
    await page.evaluate(() => (window.__late = []));
    await box.pressSequentially("m");
    await box.press("ArrowDown");
    ok("the next list is not there yet", (await options()) === "/add,/model,/mobile", await options());
    await until(() => page.evaluate(() => window.__late.length > 0), 5);
    await page.evaluate(() => { const late = window.__late; window.__late = null; late.forEach((show) => show()); });
    ok("then it comes", await until(async () => (await options()) === "/model,/mobile", 5), await options());
    await page.waitForTimeout(150);
    await box.press("Enter");
    ok("Enter takes the one that was chosen", await until(async () => (await box.inputValue()).trim() === "/model", 3), await box.inputValue());
  }),
  test("slash-typo", { setup: `const line = "─".repeat(60), all = ["mobile", "model", "compact"]; let text = "";
    const draw = () => { const list = text.startsWith("/") ? all.filter((c) => c.startsWith(text.slice(1))) : [];
      return "\\x1b[2J\\x1b[H\\r\\n" + line + "\\r\\n❯ " + (text || "\\x1b[2mTry it\\x1b[0m") + "\\r\\n" + line + "\\r\\n" + (text && !list.length ? "  No commands match" : list.map((c, i) => (i ? "    /" : "  ❯ /") + c.padEnd(20) + "About " + c).join("\\r\\n")); };
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { for (const k of a.data.replace(/\\x1b(?:[[O][?\\d;]*[A-Za-z])?/g, "")) text = k === "\\x7f" ? text.slice(0, -1) : text + k; const now = draw(); setTimeout(() => window.__demo.out("s3", now), 250); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const options = async () => (await page.getByRole("option").allInnerTexts()).map((o) => o.trim().split("\n")[0]).join();
    await box.click();
    await box.pressSequentially("/mo", { delay: 60 });
    ok("lists what the CLI lists", await until(async () => (await options()) === "/mobile,/model"), await options());
    for (const pause of [0, 120, 300, 900]) {
      await box.pressSequentially("d", { delay: 60 });
      await page.waitForTimeout(pause);
      await box.pressSequentially("q", { delay: 60 });
      await page.waitForTimeout(pause);
      await box.press("Backspace");
      await page.waitForTimeout(1800);
      ok(`and again once a typo was taken out (${pause})`, await until(async () => (await options()) === "/model"), await options());
      await box.press("Backspace");
      await page.waitForTimeout(1200);
      ok(`and one letter less (${pause})`, await until(async () => (await options()) === "/mobile,/model"), await options());
    }
    await box.press("Escape");
    ok("Esc closes it", await until(async () => (await options()) === ""), await options());
    await box.pressSequentially("d");
    ok("written on, it is there again", await until(async () => (await options()) === "/model"), await options());
  }),

  // After a slash the chat shows the list the CLI itself draws, here by a stand-in for Claude Code.
  test("slash", { setup: `const line = "─".repeat(60), all = Array.from({ length: 30 }, (_, i) => "cmd-" + (i + 1)).concat("model", "compact"); let text = "", at = 0;
    const draw = () => { const q = text.slice(1), list = text.startsWith("/") ? all.filter((c) => c.startsWith(q)) : []; at = Math.min(at, Math.max(0, list.length - 1)); const from = Math.max(0, Math.min(at - 4, list.length - 8)); const left = list.length - from - 8;
      return "\\x1b[2J\\x1b[H\\r\\n" + line + "\\r\\n❯ " + (text || "\\x1b[2mTry it\\x1b[0m") + "\\r\\n" + line + "\\r\\n" + list.slice(from, from + 8).map((c, i) => (from + i === at ? "  ❯ /" : "    /") + c.padEnd(20) + "About " + c).join("\\r\\n") + (left > 0 ? "\\r\\n    ↓ " + left + " more" : ""); };
    window.__demo.screens.s3 = draw(); window.__typed = () => text; window.__keys = "";
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys += a.data; if (a.data === "\\x1b") return null; for (const k of a.data.match(/\\x1b[[O]./g) ? a.data.match(/\\x1b[[O]./g) : a.data) { if (k.length > 1) at += /B/.test(k) ? 1 : 0; else { text = k === "\\x7f" ? text.slice(0, -1) : text + k; at = 0; } } setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const options = async () => (await page.getByRole("option").allInnerTexts()).map((o) => o.trim().split("\n")[0]);
    await box.click();
    await box.press("/");
    ok("lists what the CLI lists", await until(async () => (await options())[0] === "/cmd-1"), await options());
    for (let i = 0; i < 45; i++) { await box.press("ArrowDown"); await page.waitForTimeout(40); }
    ok("goes on to the last one", await until(async () => { await box.press("ArrowDown"); return (await options()).length === 32; }, 8), await options());
    await box.pressSequentially("mo");
    ok("narrows it", await until(async () => (await options()).join() === "/model"), await options());
    await box.press("Enter");
    ok("fills it in and sends nothing", (await box.inputValue()) === "/model " && (await t.calls("prompt_session")).length === 0, await box.inputValue());
    ok("takes back what it typed", await until(() => page.evaluate(() => window.__typed() === "")), await page.evaluate(() => window.__typed()));
    await box.fill("/co");
    await until(async () => (await options()).join() === "/compact");
    await box.press("Escape");
    ok("Esc closes the list and leaves the text", (await until(async () => (await options()).length === 0)) && (await box.inputValue()) === "/co");
    ok("never pressed Enter in the terminal", await page.evaluate(() => !window.__keys.includes("\r")));
    await box.fill("/model");
    await until(async () => (await options()).length === 1);
    await box.press("Enter");
    ok("written in full it is sent", await until(async () => (await t.calls("prompt_session")).at(-1)?.text === "/model"), await t.calls("prompt_session"));
    await page.waitForTimeout(200);
    // In the time of the page, so that it comes after what the stand-in still has to draw.
    await page.evaluate(() => setTimeout(() => window.__demo.out("s3", "\x1b[2J\x1b[H Select a model\r\n 1. One\r\n\r\n Enter to confirm · Esc to cancel"), 60));
    const open = page.getByRole("status").filter({ hasText: "The list of /model is open in the terminal" });
    ok("tells about the list that it opened", await until(() => open.isVisible(), 4));
    ok("and stays in the chat", (await t.button("Chat").getAttribute("aria-pressed")) === "true" && (await box.isVisible()));
    await t.look("slash-list-open");
    await box.fill("hello");
    await box.press("Enter");
    // Nor later, when the list is closed and nobody thinks of it any more.
    await page.waitForTimeout(1500);
    ok("sends nothing into the list", (await t.calls("prompt_session")).at(-1)?.text === "/model" && (await box.inputValue()) === "hello", await t.calls("prompt_session"));
    await page.evaluate(() => (window.__keys = ""));
    await open.getByRole("button", { name: "Close" }).click();
    ok("can leave the list", await until(() => page.evaluate(() => window.__keys === "\x1b")), await page.evaluate(() => window.__keys));
    await open.getByRole("button", { name: "Open the terminal" }).click();
    ok("goes to the terminal when asked to", (await t.button("Terminal").getAttribute("aria-pressed")) === "true");
    await page.evaluate(() => window.__demo.out("s3", "\x1b[2J\x1b[H❯ /model\r\n  ⎿  Set model to One and saved as your\r\n     default\r\n\r\n" + "─".repeat(40) + "\r\n❯ \r\n" + "─".repeat(40)));
    await t.button("Chat").click();
    await box.waitFor();
    ok("says what became of it", await until(() => page.locator(".reynr-chat").getByText("Set model to One and saved as your default").isVisible(), 4), await page.locator(".reynr-chat").innerText());
    ok("and nothing is waited for after it", (await open.count()) === 0 && (await page.locator(".reynr-chat .animate-spin").count()) === 0);
    // The daemon waits ten seconds for the work of a command, and /model has none.
    await page.evaluate(() => { const ask = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "prompt_session") throw "reynr:prompt-busy"; return ask(c, a, ...r); }; window.__keys = ""; });
    await box.fill("next one");
    await box.press("Enter");
    ok("the next message is sent at once", await until(() => page.evaluate(() => window.__keys === "next one\r"), 3), await page.evaluate(() => window.__keys));
    await t.look("slash-list-done");
  }),

  // The list a command opens is used in the chat. The fake terminal moves as Claude Code does.
  test("list-typed", { setup: `const rule = "─".repeat(60); let typed = "", open = false, done = ""; window.__demo.metas[2].status.status = "done";
    const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n  Select model\\r\\n\\r\\n  ❯ 1. Opus\\r\\n    2. Sonnet\\r\\n\\r\\n  ↑/↓ to navigate · enter to save · esc to cancel" : "\\r\\n" + done + (typed.startsWith("/") ? "  ❯ /model          Switch model\\r\\n    /mobile         Show a code\\r\\n" : "") + rule + "\\r\\n❯ " + typed + "\\r\\n" + rule);
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { const d = a.data; if (open && d === "\\x1b") { open = false; done = "❯ /model\\r\\n  ⎿  Kept model as Opus\\r\\n\\r\\n"; } else if (d === "\\r") { open = typed.startsWith("/"); typed = ""; } else if (d >= " ") typed += d; setTimeout(() => window.__demo.out("s3", (window.__drawn = draw())), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const notes = page.locator("[data-command]").filter({ visible: true });
    await t.button("Terminal").click();
    await page.waitForTimeout(500);
    await page.keyboard.type("just words", { delay: 20 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    await page.keyboard.type("/mo", { delay: 30 });
    // The app looks at the terminal four times a second. On a busy computer its timers are late, and so are these.
    const looks = (n) => page.evaluate((n) => new Promise((r) => { const timer = setInterval(() => { if (--n <= 0) { clearInterval(timer); r(); } }, 250); }), n);
    const drawn = (words) => until(() => page.evaluate((w) => (window.__drawn ?? "").includes(w), words));
    await drawn("❯ /mo\r\n");
    await looks(2);
    await page.keyboard.press("Enter");
    await drawn("Select model");
    await looks(5);
    await page.keyboard.press("Escape");
    ok("the chat comes back", await until(async () => (await t.button("Chat").getAttribute("aria-pressed")) === "true", 6));
    ok("with the command and its result", await until(async () => /\/model[\s\S]*Kept model as Opus/.test(await notes.allInnerTexts().then((x) => x.join("|")).catch(() => "")), 4), await notes.allInnerTexts().catch(() => ""));
    ok("once, and nothing else that was written", (await notes.count()) === 1, await notes.allInnerTexts().catch(() => ""));
  }),
  // A question that comes up can't be answered by a key that was meant for the message box.
  // A field of a form is answered in the chat, and the keys of the card don't leave the chat above its end.
  test("question-field", { setup: `window.__demo.metas[2].status.status = "blocked"; window.__demo.metas[2].command = "omp"; window.__keys = []; let value = "", open = true; const wide = (s) => "│ " + s.padEnd(56) + " │"; const draw = () => "\\x1b[2J\\x1b[H" + (open ? ["╭─ Ask " + "─".repeat(52) + "╮", wide("❯ What should it do?"), wide("  │" + (value ? " " + value : "  for example: log in")), wide(""), wide("  Submit"), "╰" + "─".repeat(58) + "╯", "  ⎋ Working…", "╰─"].join("\\r\\n") : ""); window.__demo.screens.s3 = draw(); const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (a.data === "\\r") open = false; else if (!a.data.startsWith("\\x1b")) value += a.data; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.locator('[data-session-pane="s3"]').getByRole("button", { name: EN.chat, exact: true }).click();
    const field = page.locator("[data-answer]");
    ok("the field is in the chat", await until(() => field.isVisible(), 6));
    ok("with what it suggests", (await field.getAttribute("placeholder")) === "for example: log in");
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await page.waitForTimeout(700);
    await box.click();
    await page.keyboard.press("ArrowDown");
    ok("an arrow goes to it", await until(() => field.evaluate((f) => f === document.activeElement)));
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    ok("Enter sends nothing while it is empty", !(await page.evaluate(() => window.__keys.includes("\r"))));
    await page.keyboard.type("fix it");
    await t.look("question-field");
    await page.keyboard.press("Enter");
    ok("the answer is written and sent", await until(async () => /fix it,\r$/.test(await page.evaluate(() => window.__keys.filter((k) => !k.startsWith("\x1b[?")).join()))), await page.evaluate(() => window.__keys));
  }),
  test("question-keys", { setup: `window.__demo.metas[2].status.status = "blocked"; window.__keys = []; let at = 0; const names = ["Yes", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"]; const draw = () => "\\x1b[2J\\x1b[H" + "─".repeat(60) + "\\r\\n Bash command\\r\\n x\\r\\n\\r\\n" + "╌".repeat(60) + "\\r\\n touch made.txt\\r\\n" + "╌".repeat(60) + "\\r\\n\\r\\n Do you want to proceed?\\r\\n" + names.map((n, i) => (i === at ? " ❯ " : "   ") + (i + 1) + ". " + n).join("\\r\\n") + "\\r\\n\\r\\n tab to amend · esc to cancel"; window.__demo.screens.s3 = draw(); const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (/\\[B|OB/.test(a.data)) at++; else if (/\\[A|OA/.test(a.data)) at--; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const card = page.locator("[data-choices]");
    const keys = () => page.evaluate(() => window.__keys.filter((k) => !k.startsWith("\x1b[?")).map((k) => (/\[B|OB/.test(k) ? "down" : k === "\r" ? "enter" : k)).join());
    ok("the question is in the chat", await until(() => card.isVisible(), 5));
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.click();
    await page.waitForTimeout(700);
    await page.keyboard.press("Enter");
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(500);
    ok("Enter and a number in the message box don't answer it", (await keys()) === "" && (await box.inputValue()) === "1", await keys());
    await box.fill("");
    await page.keyboard.press("ArrowDown");
    ok("an arrow goes to it", await until(() => card.evaluate((c) => c === document.activeElement)));
    ok("and marks the first one at once", (await card.locator("button.bg-zinc-700").innerText().catch(() => "")).includes("Yes"));
    await page.keyboard.type("hm");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    ok("Enter after other words does nothing", (await keys()) === "", await keys());
    await page.keyboard.press("ArrowUp");
    ok("the last one is marked", (await card.locator("button.bg-zinc-700").innerText().catch(() => "")).includes("No"));
    await t.look("question-keys");
    await page.keyboard.press("Enter");
    ok("and Enter takes it", await until(async () => /^(?:down,down,enter|3)$/.test(await keys())), await keys());
  }),
  // The providers of omp, as it draws them: how many models stands beside the name, and one that is not set up starts no login.
  test("list-providers", { setup: `const all = ["✦ Roles             2/16", "⬢ All models          65", "", "● Anthropic           23", "● Web search engines  25", "", "○ Abliteration", "○ ai&"]; let at = 1, open = true; window.__demo.metas[2].command = "omp"; window.__keys = [];
    const draw = () => { const off = all[at].startsWith("○"), right = off ? [" " + all[at].slice(2) + " · not configured", "", "  " + all[at].slice(2) + " has no credentials configured", "", "  Set A_KEY in your environment", "  ❯ Log in with OAuth (⏎)", "", "  3 models in catalog:"] : [" All available models", " Kind: ◀ all ▶  chat ┆ tiny", " 🔍 >", "", "  a/one      200k ◫  free", "  a/two      200k ◫  free", "", ""];
      const pad = (s, n) => s + " ".repeat(Math.max(0, n - s.length));
      return "\\x1b[2J\\x1b[H" + (open ? ["╭─ Models " + "─".repeat(19) + "┬" + "─".repeat(40) + "╮", ...all.map((l, i) => "│" + (l ? pad((i === at ? " ❯ " : "   ") + l, 28) : " " + "─".repeat(26) + " ") + "│" + pad(right[i], right[i].includes("🔍") ? 39 : 40) + "│"), "├" + "─".repeat(28) + "┴" + "─".repeat(40) + "┤", "│ " + pad(off ? "⏎ log in · ↑/↓ providers · ⎋ close" : "⏎/→ models · ↑/↓ providers · ⎋ close", 68) + "│", "╰" + "─".repeat(69) + "╯"].join("\\r\\n") : "╭─ ⬢ One ──╮\\r\\n│          │\\r\\n╰──────────╯"); };
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { const by = /[[O]B/.test(a.data) ? 1 : /[[O]A/.test(a.data) ? -1 : 0; if (by) { do at = (at + by + all.length) % all.length; while (!all[at]); } else if (!a.data.startsWith("\\x1b[?")) window.__keys.push(a.data); setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.locator('[data-session-pane="s3"]').getByRole("button", { name: EN.chat, exact: true }).click();
    const card = page.locator("[data-list-card]"), row = (name) => card.locator("li button").filter({ hasText: name });
    ok("the providers are in the chat", await until(() => row("Anthropic").isVisible(), 5));
    const lines = await card.locator("li button").evaluateAll((all) => all.map((b) => { const n = b.querySelector("[data-count]"), r = b.getBoundingClientRect(); return { high: Math.round(r.height), count: n?.textContent ?? "", fromRight: n ? Math.round(r.right - n.getBoundingClientRect().right) : null }; }));
    ok("how many there are is said for each that says so", lines.map((l) => l.count).join() === "2/16,65,23,25,,", lines);
    ok("at the right, on the line of the name", lines.every((l) => l.high === lines.at(-1).high && (l.fromRight === null || l.fromRight < 20)), lines);
    await page.waitForTimeout(700);
    await row("Abliteration").click();
    ok("one that is not set up says what it needs", await until(() => card.locator("[data-list-lacks]").isVisible(), 5), await card.innerText());
    ok("and no login is started", (await page.evaluate(() => window.__keys.join())) === "", await page.evaluate(() => window.__keys));
    await t.look("list-providers");
  }),
  // What the terminal offers with a key is a button in the chat. Without it, no conversation could be reached here.
  test("list-offers", { setup: `const rule = "▔".repeat(60); let all = false, open = true;
    const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + rule + "\\r\\n  Resume session\\r\\n\\r\\n  ⌕ type to search\\r\\n    shop\\r\\n\\r\\n" + (all ? "  ❯ Fix the menu\\r\\n    1 hour ago · main\\r\\n\\r\\n  enter to resume · ctrl+a to only show current repo · ctrl+b to only show\\r\\n  current branch · ctrl+r to rename · esc to close" : "  No sessions in this project yet\\r\\n\\r\\n  ctrl+a to show all projects · ctrl+b to only show current branch · esc to\\r\\n  close") : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60));
    window.__demo.screens.s3 = draw(); window.__keys = [];
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (a.data === "\\x01") all = !all; else if (a.data === "\\x1b") open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const card = page.locator("[data-list-card]");
    ok("the page is in the chat", await until(() => card.isVisible(), 5));
    ok("without the folder below the search", !/shop/.test(await card.innerText()), await card.innerText());
    await page.waitForTimeout(500);
    await card.getByRole("button", { name: "Show all projects" }).click();
    ok("the button shows all projects", await until(() => card.getByText("Fix the menu").isVisible(), 5));
    ok("and turns into the way back", await until(() => card.getByRole("button", { name: "Only this project" }).isVisible()));
    ok("what is left to the terminal is named", /rename \(ctrl\+r\)/.test(await card.locator("[data-terminal-only]").innerText()), await card.locator("[data-terminal-only]").innerText());
    await t.look("list-offers");
    await until(() => card.getByRole("button", { name: "Only this project" }).isEnabled());
    // A key right after the page has changed was meant for the one before.
    await page.waitForTimeout(600);
    ok("the card has the keyboard", await card.evaluate((c) => c === document.activeElement));
    await page.keyboard.press("Control+a");
    ok("its key works too", await until(() => card.getByText("No sessions in this project yet").isVisible(), 5));
    ok("nothing else was pressed", (await page.evaluate(() => window.__keys.filter((k) => !k.startsWith("\x1b[?")).join())) === "\x01,\x01", await page.evaluate(() => window.__keys));
  }),
  // On a busy computer the card can get the next conversations only after the page was turned. A press at that moment
  // was meant for what stood there.
  test("list-late", { width: 1500, height: 1300, setup: `const every = window.setInterval.bind(window); window.setInterval = (f, ms, ...a) => every(f, ms === 250 ? 2600 : ms, ...a); const rule = "▔".repeat(60); let at = 0, from = 0, open = true; const N = 30, H = 14;
    const draw = () => { if (at < from) from = at; if (at >= from + H) from = at - H + 1; const rows = []; for (let i = from; i < from + H; i++) rows.push((i === at ? "  ❯ " : "    ") + "Talk " + (i + 1) + "\\r\\n    1 hour ago · main" + (i === from + H - 1 ? "" : "\\r\\n"));
      return "\\x1b[2J\\x1b[H" + (open ? rule + "\\r\\n  Resume session (" + (at + 1) + " of " + N + ")\\r\\n\\r\\n  ⌕ type to search\\r\\n    shop\\r\\n" + (from ? "    ↑ " + from + " more" : "") + "\\r\\n" + rows.join("\\r\\n") + (from + H < N ? "\\r\\n    ↓ " + (N - from - H) + " more" : "") + "\\r\\n\\r\\n  enter to resume · esc to close" : "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60)); };
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { if (/\\[B|OB/.test(a.data)) at = Math.min(N - 1, at + 1); else if (/\\[A|OA/.test(a.data)) at = Math.max(0, at - 1); else if (a.data === "\\r") { window.__took = at + 1; open = false; } else if (a.data === "\\x1b") open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.locator('[data-session-pane="s3"]').getByRole("button", { name: EN.chat, exact: true }).click();
    const card = page.locator("[data-list-card]"), first = () => card.locator("li").first().innerText();
    await until(() => card.isVisible(), 5);
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      // What tells the card that the terminal has changed comes late, while everything else goes on.
      const later = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...a) => later(f, ms === 40 ? 2600 : ms, ...a);
      const list = document.querySelector("[data-list-card] ul"), name = () => /Talk \d+/.exec(list.querySelector("li").innerText)[0], was = name();
      new MutationObserver((_, me) => { if (name() === was) return; me.disconnect(); list.querySelectorAll("li button")[2].click(); window.__pressed = name(); }).observe(list, { subtree: true, childList: true, characterData: true });
    });
    await card.getByRole("button", { name: "Show more" }).click();
    ok("the next ones come", await until(() => page.evaluate(() => window.__pressed), 15), await first());
    await page.waitForTimeout(1500);
    ok("a press at that moment takes nothing", (await card.isVisible()) && !(await page.evaluate(() => window.__took)), await page.evaluate(() => [window.__pressed, window.__took]));
    await card.locator("li button").nth(2).click();
    ok("a later one does", await until(() => page.evaluate(() => window.__took), 5));
  }),
  // Claude Code shows part of a long list, says how many are beyond it, and counts in the title.
  test("list-long", { width: 1500, height: 1300, setup: `const rule = "▔".repeat(60); let at = 0, from = 0, open = true; const N = 30, H = 14;
    const draw = () => { if (at < from) from = at; if (at >= from + H) from = at - H + 1; const rows = []; for (let i = from; i < from + H; i++) rows.push((i === at ? "  ❯ " : "    ") + "Talk " + (i + 1) + "\\r\\n    1 hour ago · main" + (i === from + H - 1 ? "" : "\\r\\n"));
      return "\\x1b[2J\\x1b[H" + (open ? rule + "\\r\\n  Resume session (" + (at + 1) + " of " + N + ")\\r\\n\\r\\n  ⌕ type to search\\r\\n    shop\\r\\n" + (from ? "    ↑ " + from + " more" : "") + "\\r\\n" + rows.join("\\r\\n") + (from + H < N ? "\\r\\n    ↓ " + (N - from - H) + " more" : "") + "\\r\\n\\r\\n  enter to resume · esc to close" : "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60)); };
    window.__demo.screens.s3 = draw();
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { if (/\\[B|OB/.test(a.data)) at = Math.min(N - 1, at + 1); else if (/\\[A|OA/.test(a.data)) at = Math.max(0, at - 1); else if (a.data === "\\r") { window.__took = at + 1; open = false; } else if (a.data === "\\x1b") open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    // The list takes all the room of the conversation, so there is none to wait for.
    await t.row("s3").click();
    await page.locator('[data-session-pane="s3"]').getByRole("button", { name: EN.chat, exact: true }).click();
    const card = page.locator("[data-list-card]");
    ok("the list is in the chat", await until(() => card.isVisible(), 5));
    const names = () => card.locator("li").evaluateAll((all) => all.map((e) => /Talk \d+/.exec(e.innerText)?.[0]));
    ok("each conversation is there once", (await names()).join() === Array.from({ length: 9 }, (_, i) => `Talk ${i + 1}`).join(), await names());
    ok("nine are shown, each with its key", (await card.locator("li button > span:first-child").allInnerTexts()).join() === "1,2,3,4,5,6,7,8,9");
    await t.look("list-long");
    ok("nothing is above the first", (await card.getByRole("button", { name: "Show those above" }).count()) === 0);
    // A press right after the list came was meant for something else.
    await page.waitForTimeout(600);
    const more = card.getByRole("button", { name: "Show more" });
    for (let i = 0; i < 12 && (await more.count()); i++) {
      const before = (await names()).join(), at = Date.now();
      await more.click();
      // The terminal is moved one key at a time, up to eighteen for a page: 16 s when it takes 0.9 s for each.
      ok("more are shown", await until(async () => (await names()).join() !== before, 25), (await card.innerText()).slice(-300));
      console.log(`     list-long: page ${i + 2} after ${Date.now() - at} ms`);
      await until(async () => !(await more.count()) || (await more.isEnabled()), 5);
    }
    ok("the last one is reached", (await names()).at(-1) === "Talk 30", await names());
    const up = card.getByRole("button", { name: "Show those above" });
    await page.evaluate(() => {
      const list = document.querySelector("[data-list-card] ul"), first = () => list.querySelector("li button")?.textContent, was = first();
      // As on a slow computer, where a page that is ready is seen only half a second later. It is pressed then.
      const frame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => setTimeout(() => frame(f), 500);
      new MutationObserver((_, me) => { if (first() === was) return; me.disconnect(); window.requestAnimationFrame(() => { list.querySelectorAll("li button")[2].click(); window.__pressed = true; setTimeout(() => (window.requestAnimationFrame = frame), 1500); }); }).observe(list, { subtree: true, childList: true, characterData: true });
    });
    await up.click();
    await until(() => page.evaluate(() => window.__pressed), 25);
    await page.waitForTimeout(1800);
    ok("a press as the page turns takes nothing", (await card.isVisible()) && !(await page.evaluate(() => window.__took)), await page.evaluate(() => window.__took));
    await card.getByRole("button", { name: "Show more" }).click();
    await until(async () => (await names()).includes("Talk 29"), 25);
    ok("the numbers begin again", (await card.locator("li button > span:first-child").allInnerTexts())[0] === "1");
    // Somebody who chooses from a new page has read it first.
    await page.waitForTimeout(300);
    await card.getByRole("button", { name: /Talk 29/ }).click();
    ok("another than the marked one opens", await until(() => page.evaluate(() => window.__took === 29), 5), await page.evaluate(() => window.__took));
  }),
  test("list-keys", { width: 1500, setup: `const rule = "▔".repeat(60); let at = 0, open = true; const names = ["Default (recommended)", "Opus", "Sonnet"];
    const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + rule + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + names.map((n, i) => (i === at ? "  ❯ " : "    ") + (i + 1) + ". " + n.padEnd(24) + (i ? "" : "✔") + "  About " + n).join("\\r\\n") + "\\r\\n\\r\\n  ◐ Medium effort (default) ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel" : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60));
    window.__demo.screens.s3 = draw(); window.__keys = [];
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (/\\[B|OB/.test(a.data)) at++; else if (/\\[A|OA/.test(a.data)) at--; else if (/^(\\r|s|\\x1b)$/.test(a.data)) open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const card = page.locator("[data-list-card]");
    const keys = () => page.evaluate(() => window.__keys.filter((k) => !k.startsWith("\x1b[?")).map((k) => (/\[B|OB/.test(k) ? "down" : /\[A|OA/.test(k) ? "up" : /\[C|OC/.test(k) ? "right" : k === "\r" ? "enter" : k)).join());
    ok("the list is in the chat", await until(() => card.isVisible(), 5));
    ok("and has the keyboard", await until(() => card.evaluate((c) => c === document.activeElement)));
    await page.waitForTimeout(500);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    ok("the arrows mark a choice", /Opus/.test(await card.locator("button.bg-zinc-700").innerText().catch(() => "")), await card.locator("button.bg-zinc-700").allInnerTexts());
    ok("and take nothing yet", (await keys()) === "", await keys());
    await t.look("list-keys");
    await page.keyboard.press("ArrowRight");
    ok("left and right change how much it thinks", await until(async () => (await keys()) === "right"), await keys());
    // A busy computer takes longer, and the card takes one key at a time.
    await until(() => card.getByRole("button", { name: "Raise" }).isEnabled());
    await page.keyboard.press("Enter");
    ok("Enter takes the marked one", await until(async () => (await keys()) === "right,down,enter"), await keys());
    ok("the card goes", await until(async () => (await card.count()) === 0));
    ok("and the message box has the keyboard", await until(() => page.evaluate(() => Boolean(document.activeElement?.closest(".reynr-composer")))));
  }),
  // What is painted from the first moment on. The page of the tests has a light system.
  ...[["system", "light"], ["light", "light"], ["dark", "dark"]].map(([theme, right]) =>
    test(`start-theme-${theme}`, { settings: { theme }, setup: `window.__painted = []; const look = () => { const b = document.body; if (b && document.styleSheets.length) { const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true }); c.fillStyle = getComputedStyle(b).backgroundColor; c.fillRect(0, 0, 1, 1); const [r, , , a] = c.getImageData(0, 0, 1, 1).data; if (a) window.__painted.push(r > 127 ? "light" : "dark"); } if (window.__painted.length < 90) requestAnimationFrame(look); }; look();` }, async ({ page, ok }) => {
      const seen = await page.evaluate(() => [...new Set(window.__painted)]);
      ok("one theme from the start", seen.join() === right, seen);
    })),
  // Copilot with Fusion in its list: it opens with the mark on that, not on the model in use.
  test("model-menu-fusion", { width: 1500, setup: `const names = ["Copilot Fusion", "Claude Sonnet 5.5 (default)", "Claude Opus 5.5"]; const levels = ["Low", "Medium", "High"]; let at = 0, level = 1, open = false, used = 1;
      window.__demo.metas.find((m) => m.session_id === "s3").command = "copilot";
      const box = () => " ● Done\\r\\n\\r\\n╻▄▄▄▄▄▄▄▄▄▄▄▄\\r\\n┃  \\r\\n╹▀▀▀▀▀▀▀▀▀▀▀▀\\r\\n Interactive · / commands   Claude Sonnet 5.5 · medium";
      const row = (n, i) => ((i === at ? " ❯ " : "   ") + n + (i === used ? " ✓" : "")).padEnd(34) + (i === 0 ? (i === at ? "← Standard →" : "Standard") : "200K     " + (i === at ? "← " + (i === used ? levels[level] : "Medium") + " →" : "Medium")); const edge = (l) => l.padEnd(84) + "┃";
      const list = () => "─".repeat(85) + "\\r\\n Session only. Copilot Fusion chooses a model; it does not change Autopilot or\\r\\n Assisted Permissions. Use \`/config model\` for future sessions.\\r\\n\\r\\n" + [" ".repeat(34) + "Tier", row(names[0], 0), "", " ".repeat(34) + "Context  Reasoning", "   Recommended models", row(names[1], 1), row(names[2], 2)].map(edge).join("\\r\\n") + "\\r\\n\\r\\n " + "▄".repeat(83) + "\\r\\n  ❯  Search models…\\r\\n " + "▀".repeat(83) + "\\r\\n ↑/↓ to navigate · ←/→ reasoning effort · shift+tab group: recommended · ctrl+r\\r\\n rescan providers · ctrl+x → a add · ctrl+x → m manage · enter to select · esc to\\r\\n cancel";
      const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H" + (open ? list() : box())); window.__demo.screens.s3 = box(); window.__set = () => [names[used], levels[level]];
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { open = true; at = 0; setTimeout(draw, 60); }
        if (cmd === "write_session" && args.sessionId === "s3" && open) { const d = args.data;
          if (/\\x1b[\\[O]A/.test(d)) at = Math.max(0, at - 1); else if (/\\x1b[\\[O]B/.test(d)) at = Math.min(2, at + 1); else if (at > 0 && /\\x1b[\\[O]C/.test(d)) level = Math.min(2, level + 1); else if (at > 0 && /\\x1b[\\[O]D/.test(d)) level = Math.max(0, level - 1);
          else if (d === "\\r") { used = at; open = false; } else if (d === "\\x1b") open = false;
          setTimeout(draw, 20); } return r; };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const tab = page.locator('[data-session-pane="s3"]').getByRole("button", { name: EN.chat, exact: true });
    if (await tab.isVisible()) await tab.click();
    const box = page.locator(".reynr-composer").filter({ visible: true }), menu = page.locator("[data-model-menu]").filter({ visible: true });
    await box.locator('button[title^="Model:"]').click();
    ok("the models are listed", await until(async () => (await menu.locator("[data-choice]").count()) === 3, 6), await page.locator("body").innerText());
    ok("with the levels of the model in use", await until(async () => (await menu.locator("[data-levels] button").allInnerTexts()).join() === "Low,Medium,High", 6), await menu.innerText());
    await menu.getByRole("button", { name: "High", exact: true }).click();
    ok("one of them is taken for that model", await until(async () => (await page.evaluate(() => window.__set())).join() === "Claude Sonnet 5.5 (default),High", 6), await page.evaluate(() => window.__set()));
    ok("the menu goes", await until(async () => !(await menu.isVisible()), 3));
  }),
  // Codex says that it is loading first. Where that took long, the bare screen of the terminal stayed in the chat.
  test("codex-resume-slow", { width: 1500, setup: `window.__demo.metas.find((m) => m.session_id === "s3").command = "codex";
      const box = "• Done\\r\\n\\r\\n› Ask Codex\\r\\n\\r\\n  gpt-6.2-sol high · ~/projects/shop"; window.__demo.screens.s3 = box;
      const list = (rows) => "\\x1b[2J\\x1b[3J\\x1b[H Resume a previous session\\r\\n\\r\\n Filter:  Cwd  All    Status:  Active  Archived    Sort:  Updated  Created\\r\\n\\r\\n Type to search\\r\\n\\r\\n" + rows + "\\r\\n\\r\\n" + "─".repeat(69) + "\\r\\n enter resume   ⌃a archive   esc exit   ⌃c exit   tab focus   ←/→ option\\r\\n ⌃o comfy   ⌃t preview   ⌃e exp   ↑/↓ browse";
      window.__load = () => window.__demo.out("s3", list("  Loading sessions…")); window.__loaded = () => window.__demo.out("s3", list("  › 6h ago      Run test 2\\r\\n    7h ago      hello"));` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const pane = page.locator('[data-session-pane="s3"]'), tab = pane.getByRole("button", { name: EN.chat, exact: true });
    if (await until(() => tab.isVisible(), 4)) await tab.click();
    const bare = pane.getByRole("button", { name: "Ctrl+T", exact: true });
    await page.evaluate(() => window.__load());
    await page.waitForTimeout(1200);
    ok("the bare screen is not shown while it loads", !(await bare.isVisible()));
    await page.evaluate(() => window.__loaded());
    ok("the conversations are a list", await until(async () => (await pane.locator("[data-list-card] li").count()) === 2, 5), await pane.innerText());
    ok("and not the bare screen", !(await bare.isVisible()));
  }),
  // More models than the terminal draws at a time: all are in one menu, none goes away while they are read, and the
  // last can be taken. Drawn as the real CLIs do: Claude Code writes in its edge when many keys come at once.
  test("model-menu-many", { width: 1500, setup: `const names = ["Default (recommended)", "Opus", "Fable", "Sonnet", "Haiku", "Sonnet 5.5", "Sonnet 5", "Sonnet 4.6", "Opus 5.5", "Opus 4.8", "Haiku 4.5"], ROOM = 9; const levels = ["Low", "Medium", "High"]; let at = 0, top = 0, level = 1, open = false, set = [0, 1], burst = false;
      const box = () => "❯ go\\r\\n⏺ Done\\r\\n" + "─".repeat(40) + "\\r\\n❯ \\r\\n" + "─".repeat(40) + "\\r\\n  ⏵⏵ manual mode on (shift+tab to cycle)\\r\\n";
      const edge = () => burst ? "▔".repeat(20) + " scroll wheel is sending arrow keys · pageup/pagedown to scroll ▔" : "▔".repeat(85);
      const list = () => { top = Math.max(at - ROOM + 1, Math.min(top, at)); return "\\r\\n" + edge() + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + (top > 0 ? "    ↑ " + top + " more\\r\\n" : "") + names.slice(top, top + ROOM).map((n, i) => (top + i === at ? "  ❯ " : "    ") + (top + i + 1 + ". ").padEnd(4) + (n + (top + i === set[0] ? " ✔" : "")).padEnd(25) + "  For work").join("\\r\\n") + (top + ROOM < names.length ? "\\r\\n    ↓ " + (names.length - top - ROOM) + " more" : "") + "\\r\\n\\r\\n  ◐ " + levels[level] + " effort ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel"; };
      const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H" + (open ? list() : box())); window.__demo.screens.s3 = box(); window.__set = () => [names[set[0]], levels[set[1]]];
      window.__counts = []; new MutationObserver(() => { const n = document.querySelectorAll("[data-model-menu] [data-choice]").length; if (n !== window.__counts.at(-1)) window.__counts.push(n); }).observe(document, { childList: true, subtree: true });
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { open = true; at = set[0]; level = set[1]; setTimeout(draw, 60); }
        if (cmd === "shown_model") return names[set[0]] + " · " + levels[set[1]].toLowerCase();
        if (cmd === "write_session" && args.sessionId === "s3" && open) { const d = args.data, keys = (l) => d.split("\\x1b").filter((k) => k === "[" + l || k === "O" + l).length; burst = keys("A") + keys("B") > 2;
          at = Math.max(0, Math.min(names.length - 1, at + keys("B") - keys("A"))); level = Math.max(0, Math.min(2, level + keys("C") - keys("D")));
          if (d === "\\r" || d === "s") { set = [at, level]; open = false; } else if (d === "\\x1b") open = false;
          setTimeout(draw, 20); } return r; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const button = page.locator(".reynr-composer").filter({ visible: true }).locator('button[title^="Model:"]'), menu = page.locator("[data-model-menu]").filter({ visible: true }), rows = menu.locator("[data-choice]"), said = () => menu.innerText({ timeout: 500 }).catch(() => "");
    for (const [n, want] of [[10, "Haiku 4.5"], [0, "Default (recommended)"]]) {
      await page.evaluate(() => (window.__counts = []));
      await button.click();
      ok(`${want}: all of them are there`, await until(async () => (await rows.count()) === 11, 6), await said());
      ok(`${want}: the levels too`, await until(async () => (await menu.locator("[data-levels] button").count()) === 3, 6), await said());
      await page.waitForTimeout(1200);
      ok(`${want}: nothing to page through`, !/Show (?:more|earlier|later)|more below|more above/i.test(await said()), await said());
      const counts = (await page.evaluate(() => window.__counts)).filter(Boolean);
      ok(`${want}: none went away meanwhile`, counts.every((c, i) => i === 0 || c > counts[i - 1]), counts);
      if (n) await t.look("menu");
      await rows.nth(n).click({ timeout: 3000 }).catch(() => {});
      ok(`${want}: is taken`, await until(async () => (await page.evaluate(() => window.__set()))[0] === want, 6), await page.evaluate(() => window.__set()));
      await until(async () => !(await menu.isVisible()), 4); await page.waitForTimeout(900);
    }
  }),
  // Logged in, Claude Code folds its older models behind a line of their own. Enter on it unfolds them in the same
  // list, where the mark stays. Once in a terminal with room for all, once with room
  // for nine, and once on a slow computer, where the mark is seen on its way back to the model in use.
  ...[["", 20], ["-short", 9], ["-slow", 20, 150], ["-slower", 20, 300]].map(([kind, ROOM, SLOW = 20]) => test(`model-menu-fold${kind}`, { width: 1500, setup: `const first = ["Default (recommended)", "Opus 5.6", "Sonnet 5.6", "Fable 5.2", "Haiku 5.5"], older = ["Opus 5.5", "Sonnet 5.5", "Fable 5.1", "Haiku 4.5", "Sonnet 5", "Opus 5", "Fable 5", "Opus 4.8", "Opus 4.7", "Opus 4.6"], ROOM = ${ROOM}, levels = ["Low", "Medium", "High"]; let at = 1, top = 0, level = 1, open = false, unfolded = false, set = ["Opus 5.6", 1];
      const rows = () => [...first, null, ...(unfolded ? older : [])], line = "─".repeat(40);
      const box = () => "❯ go\\r\\n⏺ Done\\r\\n" + line + "\\r\\n❯ \\r\\n" + line + "\\r\\n  ⏵⏵ manual mode on (shift+tab to cycle)\\r\\n";
      const row = (n, i) => (i === at ? "  ❯ " : "    ") + (n === null ? (unfolded ? "▾" : "▸") + "   More models" : ((i > first.length ? i : i + 1) + ".").padEnd(4) + (n + (n === set[0] ? " ✔" : "")).padEnd(23) + (i === 0 ? "Opus 5.6 · " : "") + "For complex work and everyday tasks");
      const list = () => { const all = rows(); top = Math.max(at - ROOM + 1, Math.min(top, at)); const rest = all.length - top - ROOM, fold = all[at] === null;
        return "\\r\\n" + "▔".repeat(85) + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions. For other models, use --model.\\r\\n\\r\\n" + (top > 0 ? "    ↑ " + top + " more\\r\\n" : "") + all.slice(top, top + ROOM).map((n, i) => row(n, top + i)).join("\\r\\n") + (rest > 0 ? "\\r\\n    ↓ " + rest + " more" : "") + "\\r\\n\\r\\n" + (fold ? "" : "  ◐ " + levels[level] + " effort ←/→ to adjust\\r\\n\\r\\n") + "  ↑/↓ to navigate · " + (fold ? "enter to " + (unfolded ? "hide" : "show") : "s to use this session only · enter to save") + " · esc to cancel"; };
      const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H" + (open ? list() : box())); window.__demo.screens.s3 = box(); window.__set = () => set;
      window.__counts = []; new MutationObserver(() => { const n = document.querySelectorAll("[data-model-menu] [data-choice]").length; if (n !== window.__counts.at(-1)) window.__counts.push(n); }).observe(document, { childList: true, subtree: true });
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { open = true; top = 0; unfolded = older.includes(set[0]); at = rows().indexOf(set[0]); level = set[1]; setTimeout(draw, 60); }
        if (cmd === "shown_model") return set[0] + " · " + levels[set[1]].toLowerCase();
        if (cmd === "write_session" && args.sessionId === "s3" && open) { const d = args.data, keys = (l) => d.split("\\x1b").filter((k) => k === "[" + l || k === "O" + l).length;
          at = Math.max(0, Math.min(rows().length - 1, at + keys("B") - keys("A"))); if (rows()[at] !== null) level = Math.max(0, Math.min(2, level + keys("C") - keys("D")));
          if (d === "\\r" && rows()[at] === null) unfolded = !unfolded; else if (d === "\\r" || d === "s") { set = [rows()[at], level]; open = false; } else if (d === "\\x1b") open = false;
          setTimeout(draw, ${SLOW}); } return r; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const button = page.locator(".reynr-composer").filter({ visible: true }).locator('button[title^="Model:"]'), menu = page.locator("[data-model-menu]").filter({ visible: true }), rows = menu.locator("[data-choice]"), said = () => menu.innerText({ timeout: 500 }).catch(() => "");
    const fold = menu.getByRole("button", { name: "More models" }), set = () => page.evaluate(() => window.__set());
    const levels = () => until(async () => (await menu.locator("[data-levels] button").count()) === 3, 6);
    await button.click();
    ok("the line is no model", await until(async () => (await rows.count()) === 6 && (await fold.getAttribute("aria-expanded")) === "false", 6), await said());
    ok("its arrow is not in the words", !/[▸▾]/.test(await said()), await said());
    await levels();
    await t.look("menu");
    await page.evaluate(() => (window.__counts = []));
    // Told apart from a press that the app does not take.
    const missed = await fold.click({ timeout: 3000 }).then(() => "", (e) => String(e).slice(0, 400));
    ok("the line can be pressed", missed === "", missed);
    ok("a press shows the others in the menu", await until(async () => (await rows.count()) === 15, 8), await said());
    ok("and the line is gone from between them", (await fold.count()) === 0 && /Haiku 5\.5\s+Opus 5\.5/.test(await said()), await said());
    ok("the one in use stays marked", await until(async () => /Opus 5\.6/.test(await menu.locator('[aria-current="true"]').innerText({ timeout: 300 }).catch(() => "")), 5), await said());
    ok("the levels too", await levels(), await said());
    await page.waitForTimeout(900);
    const counts = (await page.evaluate(() => window.__counts)).filter(Boolean);
    ok("none went away meanwhile", counts.every((c, i) => i === 0 || c > counts[i - 1]), counts);
    ok("nobody is sent to the terminal", (await page.getByRole("button", { name: /Open (?:the )?terminal/ }).filter({ visible: true }).count()) === 0 && (await button.isVisible()));
    await t.look("open");
    await menu.getByRole("button", { name: "Opus 4.7" }).click({ timeout: 3000 }).catch(() => {});
    ok("one of them can be taken", await until(async () => (await set())[0] === "Opus 4.7", 8), await set());
    ok("then the menu closes", await until(async () => !(await menu.isVisible()), 4));
    await page.waitForTimeout(900);
    await button.click();
    ok("and is marked the next time", await until(async () => /Opus 4\.7/.test(await menu.locator('[aria-current="true"]').innerText({ timeout: 300 }).catch(() => "")), 8), await said());
    await levels();
    await menu.getByRole("button", { name: "Opus 5.6", exact: false }).last().click({ timeout: 3000 }).catch(() => {});
    ok("back to one of the first", await until(async () => (await set())[0] === "Opus 5.6", 8), await set());
    await until(async () => !(await menu.isVisible()), 4);
    // Typed at once it was still taken for the menu of the button.
    await page.waitForTimeout(kind === "-short" ? 100 : 900);
    // The same list after the command was typed.
    const box = page.locator(".reynr-composer textarea").filter({ visible: true }), card = page.locator("[data-list-card]").filter({ visible: true }), choices = card.locator("[data-choice]");
    await box.fill("/model");
    await box.press("Enter");
    if (!(await until(() => card.isVisible(), 3))) await box.press("Enter");
    await until(async () => (await choices.count()) === 6, 5);
    // Every model that had the tick, also for a moment only.
    await page.evaluate(() => { window.__ticks = []; new MutationObserver(() => { const on = document.querySelector('[data-list-card]:not([data-model-menu]) [aria-pressed="true"]')?.innerText.trim().split("\n").find((l) => /[a-z]/i.test(l))?.trim(); if (on && on !== window.__ticks.at(-1)) window.__ticks.push(on); }).observe(document, { childList: true, subtree: true, attributes: true }); });
    // A press right after the card came is not taken, as it can be meant for what was there before.
    await page.waitForTimeout(600);
    await card.getByRole("button", { name: "More models" }).click({ timeout: 3000 }).catch(() => {});
    const numbers = async () => (await choices.allInnerTexts()).map((x) => x.trim().split(/\s+/)[0]);
    ok("typed, all of them are in one list too", await until(async () => (await choices.count()) === 15 && !/More models|Show more|Show those/.test(await card.innerText()), 8), await card.innerText({ timeout: 500 }).catch(() => ""));
    // The marked one has a tick in place of its number.
    ok("and no number is left out", (await numbers()).every((n, i) => n === String(i + 1) || !/^\d+$/.test(n)), await numbers());
    // The one with the tick is what the button saves, and the grey one is what Enter takes. They must be the same.
    // None is grey while the keyboard is elsewhere, where Enter takes nothing.
    const ticked = () => choices.evaluateAll((all) => all.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.innerText.trim().split("\n").find((l) => /[a-z]/i.test(l)) ?? "").join());
    const grey = () => choices.evaluateAll((all) => all.filter((b) => b.classList.contains("bg-zinc-700")).map((b) => b.innerText.trim().split("\n").find((l) => /[a-z]/i.test(l)) ?? "").join());
    const both = async () => [await ticked(), await grey()], same = () => until(async () => { const [a, b] = await both(); return a !== "" && (b === "" || a === b); }, 4);
    ok("the one in use is still marked", await until(async () => (await ticked()) === "Opus 5.6", 4), await both());
    ok("and no other", await same(), await both());
    await t.look("typed");
    await choices.last().scrollIntoViewIfNeeded();
    await card.locator("ul").hover(); await page.mouse.wheel(0, 2000); await page.waitForTimeout(500); await page.mouse.wheel(0, -4000); await page.waitForTimeout(500);
    ok("looking through all of them marks no other", (await ticked()) === "Opus 5.6", await both());
    ok("the button to save stays in view", await card.getByRole("button", { name: "Save", exact: true }).evaluate((b) => { const r = b.getBoundingClientRect(); const c = b.closest("[data-list-card]").getBoundingClientRect(); return r.bottom <= c.bottom && r.top >= c.top; }));
    await card.getByRole("button", { name: /Opus 4\.6/ }).click({ timeout: 3000 }).catch(() => {});
    ok("the last one can be marked", await until(async () => (await ticked()) === "Opus 4.6", 6), await both());
    ok("only it", await same(), await both());
    // Where the CLI is slow the next one is pressed while the mark is still on its way to this one.
    await page.waitForTimeout(SLOW > 20 ? 50 : 700);
    const ticks = await page.evaluate(() => window.__ticks);
    ok("none in between was marked on the way", ticks.every((x) => x === "Opus 5.6" || x === "Opus 4.6") && ticks.at(-1) === "Opus 4.6", ticks);
    if (SLOW === 20) await page.waitForTimeout(600);
    await card.getByRole("button", { name: /Sonnet 5\.6/ }).click({ timeout: 3000 }).catch(() => {});
    ok("the last press counts", await until(async () => /Sonnet 5\.6/.test(await ticked()), 4), await both());
    ok("a press marks one and not two", await same(), await both());
    if (SLOW === 20) await page.waitForTimeout(600);
    const pressed = Date.now(), name = kind;
    if (SLOW === 300) await card.getByRole("button", { name: "Save", exact: true }).click({ timeout: 3000 }).catch(() => {});
    else await page.keyboard.press("Enter");
    ok(`${SLOW === 300 ? "Save" : "Enter"} takes the one that was pressed`, await until(async () => (await set())[0] === "Sonnet 5.6", SLOW === 300 ? 20 : 6), [await set(), await both()]);
    if (process.env.TELL) console.log(name, "saved after", Date.now() - pressed);
  })),
  // Codex as most have it: no line about permissions at its start, a model that is not in its list, numbers for
  // nine only, and a screen that comes in two pieces, with the signals for its begin and end.
  test("model-menu-codex", { width: 1500, setup: `window.__demo.metas.find((m) => m.session_id === "s3").command = "codex";
      const names = ["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.1 Terra", "GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Sol", "GPT-5.6 Terra", "GPT-5.5"], ROOM = 8, levels = ["Low", "Medium (default)", "High"]; let at = 0, top = 0, page = "", used = -1, level = -1;
      const head = "  >_ OpenAI Codex (v0.180.0)\\r\\n     ~/projects/shop\\r\\n\\r\\n", foot = "\\r\\n\\r\\n  enter select · esc back";
      const model = () => used < 0 ? "gpt-54 high" : names[used].toLowerCase().replace(" ", "-") + " " + levels[level].split(" ")[0].toLowerCase();
      const box = () => head + "› Ask Codex to do anything\\r\\n\\r\\n  " + model() + " · ~/projects/shop\\r\\n  ? for shortcuts";
      const list = () => { top = Math.max(at - ROOM + 1, Math.min(top, at)); return head + "  Select Model and Effort\\r\\n\\r\\n" + (top > 0 ? "↑" : "") + "\\r\\n" + names.slice(top, top + ROOM).map((n, i) => (top + i === at ? "› " : "  ") + (top + i < 9 ? top + i + 1 + ". " : "    ") + (n + (top + i === used ? " (current)" : "")).padEnd(24) + "  A model for work.").join("\\r\\n") + "\\r\\n" + (top + ROOM < names.length ? "↓" : "") + foot; };
      const think = () => head + "  Select Reasoning Level for " + names[used0] + "\\r\\n\\r\\n" + levels.map((l, i) => (i === at ? "› " : "  ") + (i + 1) + ". " + l.padEnd(20) + "  How much it thinks.").join("\\r\\n") + foot; let used0 = 0;
      const draw = () => { const all = page === "list" ? list() : page === "think" ? think() : box(), half = Math.floor(all.length * 0.6); window.__demo.out("s3", "\\x1b[?2026h\\x1b[2J\\x1b[3J\\x1b[H" + all.slice(0, half)); setTimeout(() => window.__demo.out("s3", all.slice(half) + "\\x1b[?2026l"), 70); }; window.__demo.screens.s3 = box(); window.__set = () => model();
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { page = "list"; at = Math.max(0, used); setTimeout(draw, 60); }
        if (cmd === "write_session" && args.sessionId === "s3" && page) { const d = args.data, keys = (l) => d.split("\\x1b").filter((k) => k === "[" + l || k === "O" + l).length;
          at = Math.max(0, Math.min((page === "list" ? names : levels).length - 1, at + keys("B") - keys("A")));
          if (d === "\\r") { if (page === "list") { used0 = at; at = 1; page = "think"; } else { used = used0; level = at; page = ""; } } else if (d === "\\x1b") page = "";
          setTimeout(draw, 20); } return r; };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const pane = page.locator('[data-session-pane="s3"]'), tab = pane.getByRole("button", { name: EN.chat, exact: true });
    if (await until(() => tab.isVisible(), 4)) await tab.click();
    const button = page.locator(".reynr-composer").filter({ visible: true }).locator('button[title^="Model:"]'), menu = page.locator("[data-model-menu]").filter({ visible: true }), rows = menu.locator("[data-choice]"), said = () => menu.innerText({ timeout: 500 }).catch(() => "");
    await button.click();
    ok("all of them are there", await until(async () => (await rows.count()) === 11, 8), await said());
    ok("the start of Codex is not their title", !/OpenAI Codex/.test(await said()), await said());
    ok("it says why there are no levels", await until(() => menu.locator("[data-no-levels]").isVisible(), 3), await said());
    await t.look("menu");
    await rows.nth(10).click({ timeout: 3000 }).catch(() => {});
    ok("then it asks how much to think", await until(async () => /High/.test(await said()), 8), await said());
    await page.waitForTimeout(500);
    await menu.getByRole("button", { name: /High/ }).first().click({ timeout: 3000 }).catch(() => {});
    ok("both are taken", await until(async () => (await page.evaluate(() => window.__set())) === "gpt-5.5 high", 6), await page.evaluate(() => window.__set()));
    await until(async () => !(await menu.isVisible()), 4); await page.waitForTimeout(900);
    await button.click();
    ok("the next time all are there, with the way to the levels", await until(async () => (await rows.count()) === 11 && (await menu.locator("[data-to-levels]").isVisible()), 6), await said());
  }),
  // What the chat covers must not be drawn: with an agent that redraws its screen all the time the chat stuttered.
  test("covered-terminal", { setup: `window.__drawn = 0; for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) for (const f of ["drawElementsInstanced", "drawElements", "drawArrays"]) { const real = C?.prototype[f]; if (real) C.prototype[f] = function (...a) { if (this.canvas.isConnected && this.canvas.closest("[data-session-pane=s3]")) window.__drawn++; return real.apply(this, a); }; }
      new MutationObserver((all) => { for (const m of all) if (m.target.parentElement?.closest?.("[data-session-pane=s3] .xterm-rows")) window.__drawn++; }).observe(document, { subtree: true, childList: true, characterData: true });` }, async ({ page, ok, row, look }) => {
    await row("s3").click();
    const pane = page.locator('[data-session-pane="s3"]');
    const show = (name) => pane.getByRole("button", { name, exact: true }).click();
    const busy = (word) => page.evaluate(async (w) => { for (let i = 0; i < 30; i++) { window.__demo.out("s3", `\x1b[2J\x1b[H${w} ${i}\r\n${"#".repeat(60)}\r\n`); await new Promise((r) => setTimeout(r, 20)); } }, word);
    const drawn = async (what) => { await page.evaluate(() => (window.__drawn = 0)); await what(); await page.waitForTimeout(300); return page.evaluate(() => window.__drawn); };
    await show("Terminal");
    await page.waitForTimeout(600);
    const seen = await drawn(() => busy("seen"));
    ok("the terminal is drawn while it is seen", seen > 5, seen);
    await show(EN.chat);
    await pane.locator(".reynr-chat").waitFor();
    await page.waitForTimeout(600);
    const covered = await drawn(() => busy("covered"));
    ok("and not while the chat covers it", covered === 0, covered);
    const size = () => pane.locator(".xterm-screen").evaluate((e) => [e.clientWidth, e.clientHeight]);
    const before = await size();
    await page.setViewportSize({ width: 1180, height: 640 });
    await page.waitForTimeout(600);
    ok("its size still follows the window", (await size()).join() !== before.join(), [before, await size()]);
    const back = await drawn(() => show("Terminal"));
    ok("what came meanwhile is drawn when it is seen again", back > 0, back);
    const place = await pane.locator(".xterm-screen").evaluate((e) => { const a = e.getBoundingClientRect(), b = e.closest("[data-session-pane]").getBoundingClientRect(); return [a.left >= b.left, a.right <= b.right + 1, a.bottom <= b.bottom + 1]; });
    ok("in its place", place.every(Boolean), place);
    await look("back");
  }),
  test("model-menu-busy", { width: 1500, setup: `window.__demo.metas[2].status.status = "working"; const rule = "▔".repeat(60); const names = ["Default (recommended)", "Opus", "Haiku"]; const levels = ["Low", "Medium", "High", "Max"]; let at = 0, level = 1, open = false, set = [0, 1], typed = "";
      const mode = ["manual mode", "accept edits", "plan mode"]; let m = 0;
      const box = () => "❯ go\\r\\n⏺ Done\\r\\n" + "─".repeat(40) + "\\r\\n❯ \\r\\n" + "─".repeat(40) + "\\r\\n  ⏵⏵ " + mode[m] + " on (shift+tab to cycle)\\r\\n";
      const list = () => "\\r\\n" + rule + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + names.map((n, i) => (i === at ? "  ❯ " : "    ") + (i + 1) + ". " + (n + (i === set[0] ? " ✔" : "")).padEnd(25) + "  Opus 5.6 · For work").join("\\r\\n") + "\\r\\n\\r\\n  ◐ " + levels[level] + " effort ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel";
      const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H" + (open ? list() : box())); window.__demo.screens.s3 = box(); window.__set = () => [names[set[0]], levels[set[1]], window.__how];
      const invoke = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (cmd, args) => { const r = await invoke(cmd, args);
        if (cmd === "prompt_session" && args.sessionId === "s3" && JSON.stringify(args).includes("/model")) { open = true; at = set[0]; level = set[1]; setTimeout(draw, 60); }
        if (cmd === "shown_model") return names[set[0]] + " · " + levels[set[1]].toLowerCase();
        if (cmd === "write_session" && args.sessionId === "s3") { const d = args.data;
          if (open) { if (/\\x1b[\\[O]A/.test(d)) at = Math.max(0, at - 1); else if (/\\x1b[\\[O]B/.test(d)) at = Math.min(2, at + 1); else if (/\\x1b[\\[O]C/.test(d)) level = Math.min(3, level + 1); else if (/\\x1b[\\[O]D/.test(d)) level = Math.max(0, level - 1);
            else if (d === "\\r" || d === "s") { set = [at, level]; window.__how = d; open = false; } else if (d === "\\x1b") open = false; }
          else if (d === "\\x1b[Z") m = (m + 1) % 3;
          setTimeout(draw, 20); } return r; };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const button = page.locator(".reynr-composer").filter({ visible: true }).locator('button[title^="Model:"]');
    const menu = page.locator("[data-model-menu]").filter({ visible: true });
    await until(() => button.isVisible(), 6);
    ok("the agent works", await page.getByRole("button", { name: "Stop", exact: true }).filter({ visible: true }).isVisible());
    ok("the model can be pressed meanwhile", !(await button.isDisabled()));
    await button.click({ timeout: 2000 }).catch(() => {});
    ok("its menu opens", await until(async () => (await menu.locator("[data-choice]").count()) === 3, 6), await page.locator("body").innerText());
    const pressed = await menu.locator("[data-choice]").nth(2).click({ timeout: 2000 }).then(() => "pressed", (err) => String(err).slice(0, 1500));
    ok("and takes a model", await until(async () => (await page.evaluate(() => window.__set()))[0] === "Haiku", 5), [await page.evaluate(() => window.__set()), pressed]);
  }),
  // Closed while it looked for the levels, it went on with ←, and Claude Code went to its list of sessions.
  test("model-menu-left-early", { width: 1500, setup: MODEL_MENU + `; window.__keys = []; window.__late = 150;
      const early = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = (cmd, args) => { if (cmd === "write_session" && args.sessionId === "s3") window.__keys.push(args.data); return early(cmd, args); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const button = page.locator(".reynr-composer").filter({ visible: true }).locator('button[title^="Model:"]');
    await button.click();
    await page.waitForFunction(() => window.__keys.some((k) => /\x1b[\[O][CD]/.test(k)), null, { polling: 5 });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1500);
    const keys = await page.evaluate(() => window.__keys);
    ok("no key follows Esc", keys.includes("\x1b") && keys.at(-1) === "\x1b", keys);
    await button.click();
    const menu = page.locator("[data-model-menu]").filter({ visible: true });
    ok("the levels are found the next time", await until(async () => (await menu.locator("[data-levels] button").allInnerTexts()).join() === "Low,Medium,High,Max", 6), await menu.innerText().catch(() => "no menu"));
  }),
  test("model-menu", { width: 1500, setup: MODEL_MENU }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.locator(".reynr-composer").filter({ visible: true });
    const button = box.locator('button[title^="Model:"]');
    const menu = page.locator("[data-model-menu]").filter({ visible: true });
    const now = () => page.evaluate(() => window.__set());
    const open = async () => { await button.click(); await until(() => menu.isVisible(), 6); await page.waitForTimeout(500); };
    ok("the button says the model and how much it thinks", await until(async () => /Default \(recommended\) · Medium/.test(await button.innerText()), 4), await button.innerText());
    await open();
    ok("the models are in a menu", (await menu.locator("[data-choice]").count()) === 3, await page.locator("body").innerText());
    ok("the levels it has are found", await until(async () => (await menu.locator("[data-levels] button").allInnerTexts()).join() === "Low,Medium,High,Max", 5), await menu.innerText());
    ok("and the one that is set stays", (await menu.locator('[aria-pressed="true"]').innerText()) === "Medium");
    const place = await menu.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.top >= 0, r.bottom <= innerHeight, r.right <= innerWidth]; });
    ok("all of it is in the window", place.every(Boolean), place);
    await t.look("open");
    await page.keyboard.press("Escape");
    await until(async () => !(await menu.isVisible()), 4);
    ok("Esc changes nothing", (await now()).slice(0, 2).join() === "Default (recommended),Medium", await now());
    ok("and the cursor is in the box", await until(() => page.evaluate(() => document.activeElement?.tagName === "TEXTAREA" && !!document.activeElement.closest(".reynr-composer")), 4));
    // Right after it was closed the terminal still shows the list. The press was lost then.
    for (const late of [250, 120]) {
      await page.evaluate((ms) => { window.__late = ms; }, late);
      await open();
      await page.keyboard.press("Escape");
      await until(async () => !(await menu.isVisible()), 4);
      await button.click();
      ok(`it opens again at once, with the list still there for ${late} ms`, await until(async () => (await menu.locator("[data-choice]").count()) === 3, 5), await page.locator(".reynr-composer").filter({ visible: true }).innerText());
      await page.waitForTimeout(600);
      await page.keyboard.press("Escape");
      await until(async () => !(await menu.isVisible()), 4); await page.waitForTimeout(900);
    }
    await page.evaluate(() => { window.__late = 0; });
    await open();
    await menu.locator("[data-choice]").nth(2).click();
    ok("a press takes a model", await until(async () => (await now()).join() === "Haiku,Medium,\r", 5), await now());
    ok("and the button says so", await until(async () => /^Haiku · Medium/.test(await button.innerText()), 5), await button.innerText());
    await until(async () => !(await menu.isVisible()), 4); await page.waitForTimeout(900);
    await open();
    await menu.getByRole("checkbox").check();
    await menu.getByRole("button", { name: "Max", exact: true }).click();
    ok("a press takes a level, for this task only when ticked", await until(async () => (await now()).join() === "Haiku,Max,s", 5), await now());
    await until(async () => !(await menu.isVisible()), 4); await page.waitForTimeout(1300);
    ok("nothing of it is left in the chat", !/\/model/.test(await page.locator("[data-chat]").filter({ visible: true }).innerText()), await page.locator("[data-chat]").filter({ visible: true }).innerText());
    const mode = box.locator('button[title^="Mode:"]');
    await mode.click();
    const rows = page.locator('[role="menuitemradio"]');
    ok("the modes are in a menu, with the one in use ticked", (await rows.count()) === 4 && (await rows.nth(0).getAttribute("aria-checked")) === "true", await rows.allInnerTexts());
    await t.look("mode");
    await rows.nth(2).click();
    ok("a press goes to that mode", await until(async () => /plan/i.test(await mode.innerText()), 6), await mode.innerText());
    await page.waitForTimeout(300);
    await mode.click();
    await rows.nth(3).click();
    ok("one that this CLI lacks now is said and left out", await until(() => page.getByText(/This mode is not available now/).isVisible(), 6));
    await mode.click();
    ok("it is not offered again", (await rows.count()) === 3, await rows.allInnerTexts());
    // The cursor can be taken away while it is open.
    await page.evaluate(() => document.querySelector(".reynr-composer textarea")?.focus());
    await page.keyboard.press("Escape");
    ok("Esc closes it from anywhere", await until(async () => (await rows.count()) === 0, 3));
  }),

  test("list-number", { width: 1500, setup: `const rule = "▔".repeat(60); let at = 0, open = true; const names = ["Default (recommended)", "Opus", "Sonnet"];
    const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + rule + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + names.map((n, i) => (i === at ? "  ❯ " : "    ") + (i + 1) + ". " + n.padEnd(24) + (i ? "" : "✔") + "  About " + n).join("\\r\\n") + "\\r\\n\\r\\n  ◐ Medium effort (default) ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel" : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60));
    window.__demo.screens.s3 = draw(); window.__keys = [];
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (/\\[B|OB/.test(a.data)) at++; else if (/\\[A|OA/.test(a.data)) at--; else if (/^(\\r|s|\\x1b)$/.test(a.data)) open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const card = page.locator("[data-list-card]");
    await until(() => card.isVisible(), 5);
    await page.waitForTimeout(600);
    await page.keyboard.press("3");
    ok("a number takes its choice", await until(async () => (await page.evaluate(() => window.__keys.filter((k) => /\[B|OB|^\r$/.test(k)).length)) === 3), await page.evaluate(() => window.__keys));
  }),
  test("list", { width: 1500, setup: `const rule = "▔".repeat(60); let at = 0, open = true; const names = ["Default (recommended)", "Opus", "Sonnet"];
    const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + rule + "\\r\\n  Select model\\r\\n  Your pick is the default for new sessions.\\r\\n\\r\\n" + names.map((n, i) => (i === at ? "  ❯ " : "    ") + (i + 1) + ". " + n.padEnd(24) + (i ? "" : "✔") + "  About " + n).join("\\r\\n") + "\\r\\n\\r\\n  ◐ Medium effort (default) ←/→ to adjust\\r\\n\\r\\n  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel" : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60));
    window.__demo.screens.s3 = draw(); window.__keys = [];
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (/\\[B|OB/.test(a.data)) at++; else if (/\\[A|OA/.test(a.data)) at--; else if (/^(\\r|s|\\x1b)$/.test(a.data)) open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const card = page.locator("[data-list-card]");
    ok("the list is in the chat", await until(() => card.isVisible(), 5));
    ok("with every choice", (await card.locator("li").count()) === 3 && (await card.innerText()).includes("About Opus"), await card.innerText().catch(() => ""));
    await t.look("list");
    await page.waitForTimeout(500);
    await card.getByRole("button", { name: /Sonnet/ }).click();
    ok("a press marks it", await until(async () => (await card.getByRole("button", { name: /Sonnet/ }).getAttribute("aria-pressed")) === "true"));
    ok("and does not take it", await page.evaluate(() => !window.__keys.includes("\r")));
    await page.waitForTimeout(200);
    await card.getByRole("button", { name: "Save", exact: true }).click();
    ok("Save takes it and the card goes", (await until(async () => (await card.count()) === 0)) && (await page.evaluate(() => window.__keys.at(-1))) === "\r");
    ok("and stays in the chat", (await t.button("Chat").getAttribute("aria-pressed")) === "true");
  }),
  test("list-esc", { setup: `let open = true; const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + "▔".repeat(60) + "\\r\\n  Select model\\r\\n\\r\\n  ❯ ✔ Auto\\r\\n      Dark mode\\r\\n\\r\\n  ↑/↓ to navigate · enter to select · esc to cancel" : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60)); window.__demo.screens.s3 = draw(); window.__keys = [];
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (a.data === "\\x1b") open = false; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const card = page.locator("[data-list-card]");
    ok("the list is in the chat", await until(() => card.isVisible(), 5));
    await page.getByRole("textbox", { name: EN.box }).filter({ visible: true }).press("Escape");
    ok("Esc closes it with one key", (await until(async () => (await card.count()) === 0)) && (await page.evaluate(() => window.__keys.filter((k) => !k.startsWith("\x1b[?")).join())) === "\x1b", await page.evaluate(() => window.__keys));
  }),
  // Another command than those of the chat: only named, also while its page can be read as a list.
  test("page-sent", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; const rule = "─".repeat(60); const page = "\\x1b[2J\\x1b[H" + "▔".repeat(60) + "\\r\\n  Theme\\r\\n\\r\\n  ❯ ✔ Auto\\r\\n      Dark mode\\r\\n\\r\\n  ↑/↓ to navigate · enter to select · esc to cancel"; const empty = "\\x1b[2J\\x1b[H" + rule + "\\r\\n❯ \\r\\n" + rule; window.__keys = []; let inner = true; window.__demo.metas[2].status.status = "done"; window.__demo.screens.s3 = empty;
    window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "prompt_session") { setTimeout(() => window.__demo.out("s3", page), 100); return null; } if (c === "write_session" && a.sessionId === "s3") { window.__keys.push(a.data); if (a.data === "\\x1b") { if (inner) inner = false; else setTimeout(() => window.__demo.out("s3", empty), 20); } return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("/theme ");
    await box.press("Enter");
    const said = page.locator("[data-open-in-terminal]").filter({ visible: true });
    ok("it says which command is open", await until(async () => /\/theme is open in the terminal/.test(await said.innerText().catch(() => "")), 6), await said.innerText().catch(() => ""));
    ok("no list is shown", (await page.locator("[data-list-card]").count()) === 0);
    await t.look("page-sent");
    await said.getByRole("button", { name: "Close", exact: true }).click();
    // The app counts its waits in looks and not in time, so a computer that is busy takes longer.
    const from = Date.now();
    const gone = await until(async () => (await said.count()) === 0, 20);
    if (process.env.TIMES) console.log(`     page-sent took ${Date.now() - from} ms`);
    ok("Close closes it, also when that takes two keys, and presses no more", gone && (await page.evaluate(() => window.__keys.filter((k) => k === "\x1b").length)) === 2, { took: Date.now() - from, open: await said.count(), keys: await page.evaluate(() => window.__keys) });
  }),
  // As Claude Code draws it with a subscription: on, its menu, and off.
  ...[["remote-en", EN], ["remote-ko", KO]].map(([name, names]) => test(name, { lang: names === KO ? "ko" : undefined, setup: `const quick = window.__TAURI_INTERNALS__.invoke; const rule = "─".repeat(60), url = "https://claude.ai/code/session_01TEST"; window.__keys = [];
    let said = [], page = null, at = 2; const choices = ["Disconnect this session", "Show QR code   Scan with your phone to open this session", "Continue"];
    const draw = () => window.__demo.out("s3", "\\x1b[2J\\x1b[H" + [...said, ...(page === "menu" ? ["▔".repeat(60), "  Remote Control", "", "  This session is available in the Claude mobile app and at", "  " + url + ".", "", ...choices.map((c, i) => (i === at ? "  ❯ " : "    ") + c), "", "  ↑/↓ to navigate · enter to select · esc to close"] : page === "code" ? ["▔".repeat(60), "  Remote Control", "", "  ██ ▄▄▄ █▀█ ██", "  ██ █ █ ▄▀▄ ██", "", "  ❯ Back", "", "  enter to select · esc to close"] : [rule, "❯ ", rule])].join("\\r\\n"));
    window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => {
      if (c === "prompt_session") { said.push("❯ " + a.text, ""); setTimeout(() => { if (said.some((l) => l.includes("is active"))) { page = "menu"; at = 2; } else said.push("  /remote-control is active · Continue here, on your phone, or at", "  " + url, ""); draw(); }, 900); draw(); return null; }
      if (c === "write_session" && a.sessionId === "s3" && !a.data.startsWith("\\x1b[?")) { window.__keys.push(a.data); if (/^\\x1b.A$/.test(a.data)) at = Math.max(0, at - 1); if (/^\\x1b.B$/.test(a.data)) at = Math.min(2, at + 1); if (a.data === "\\x1b") page = null; if (a.data === "\\r" && page === "menu") { if (at === 0) { said[said.length - 1] = "  ⎿  Remote Control disconnected."; said.push(""); } page = at === 1 ? "code" : null; } setTimeout(draw, 20); return null; }
      return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t, ko = names === KO;
    await chat(t, names);
    const box = page.getByRole("textbox", { name: names.box }).filter({ visible: true });
    const send = async () => { await box.fill("/remote-control "); await box.press("Enter"); };
    const text = () => page.locator(".reynr-chat").filter({ visible: true }).innerText();
    await send();
    const address = page.locator("[data-remote-address]").filter({ visible: true });
    ok("the chat says that it is on", await until(async () => (ko ? /원격 연결을 켰습니다/ : /Remote control is on/).test(await text()) && (await address.count()) === 1, 8), (await text()).slice(-300));
    ok("and does not lead to the terminal for it", !(ko ? /터미널 보기/ : /Show the terminal/).test(await text()));
    await address.click();
    ok("the address opens in the browser or is copied", await until(() => page.getByRole("menuitem", { name: ko ? "브라우저에서 열기" : "Open in browser" }).isVisible(), 3));
    await t.look("on");
    await page.keyboard.press("Escape");
    await send();
    const card = page.locator("[data-list-card]");
    ok("pressed again its menu is in the chat", await until(async () => (await card.locator("li").count()) === 3, 6), await text());
    await t.look("menu");
    await page.waitForTimeout(600);
    await card.getByRole("button", { name: ko ? /QR 코드 보기/ : /Show QR code/ }).click();
    ok("its code is left to the terminal", await until(async () => (await page.locator("[data-open-in-terminal]").filter({ visible: true }).count()) === 1 && (await card.count()) === 0, 6));
    await page.locator("[data-open-in-terminal]").filter({ visible: true }).getByRole("button", { name: ko ? "닫기" : "Close", exact: true }).click();
    await until(async () => (await page.locator("[data-open-in-terminal]").count()) === 0, 10);
    await page.waitForTimeout(1200);
    await send();
    await until(async () => (await card.locator("li").count()) === 3, 6);
    await page.waitForTimeout(600);
    await card.getByRole("button", { name: ko ? /연결 끊기/ : /Disconnect/ }).click();
    ok("and that it is off", await until(async () => (ko ? /원격 연결을 끊었습니다/ : /Remote Control disconnected/).test(await text()), 8), [(await text()).slice(-300), await page.evaluate(() => window.__keys)]);
  })),
  // A page that the chat does not show is only named, with a button to the terminal.
  test("page", { setup: `let open = true, tab = 0, at = 0; const tabs = ["Status", "Config"]; const draw = () => "\\x1b[2J\\x1b[H" + (open ? "\\r\\n" + "▔".repeat(60) + "\\r\\n  Settings  " + tabs.map((n, i) => (i === tab ? "\\x1b[7m " + n + " \\x1b[27m" : " " + n + " ")).join(" ") + "\\r\\n\\r\\n" + ["Show tips", "Verbose"].map((n, i) => (at === i + 1 ? "  ❯ " : "    ") + n.padEnd(24) + "on").join("\\r\\n") + "\\r\\n\\r\\n  " + (at ? "↑/↓ to navigate · space to toggle" : "↓ to navigate · ←/→ to switch") + " · esc to close" : "\\r\\n" + "─".repeat(60) + "\\r\\n❯ \\r\\n" + "─".repeat(60)); window.__demo.screens.s3 = draw(); window.__open = () => { open = true; at = 0; window.__demo.out("s3", draw()); };
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3") { if (a.data === "\\x1b") open = false; else if (/^\\x1b.C$/.test(a.data)) tab = 1; else if (/^\\x1b.B$/.test(a.data)) at++; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const said = page.locator("[data-open-in-terminal]").filter({ visible: true });
    ok("the chat says that it is open", await until(() => said.isVisible(), 5));
    ok("and shows no list or page", (await page.locator("[data-list-card], [data-screen-card]").count()) === 0);
    ok("nothing is pressed or opened by itself", (await t.button("Chat").getAttribute("aria-pressed")) === "true");
    await t.look("page");
    await said.getByRole("button", { name: "Open the terminal" }).click();
    ok("its button shows the terminal", await until(async () => (await t.button("Terminal").getAttribute("aria-pressed")) === "true"));
    await t.button("Chat").click();
    await until(() => said.isVisible(), 5);
    await said.getByRole("button", { name: "Close", exact: true }).click();
    ok("Close closes it", await until(async () => (await said.count()) === 0, 5));
    await page.evaluate(() => window.__open());
    await until(() => said.isVisible(), 5);
    await page.getByRole("textbox", { name: EN.box }).filter({ visible: true }).press("Escape");
    ok("so does Esc", await until(async () => (await said.count()) === 0, 5));
    await t.button("Terminal").click();
    await page.waitForTimeout(1500);
    ok("the terminal stays when it is chosen", (await t.button("Terminal").getAttribute("aria-pressed")) === "true");
    // Who goes on writing in the terminal after a page was closed stays there.
    await page.evaluate(() => window.__open());
    await page.waitForTimeout(900);
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("write_session", { sessionId: "s3", data: "\x1b" }));
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__demo.out("s3", "\x1b[A\x1b[3Gone"));
    await page.waitForTimeout(1800);
    ok("the terminal stays while something is written there", (await t.button("Terminal").getAttribute("aria-pressed")) === "true");
    await page.evaluate(() => window.__open());
    // The app has to see it open twice, which takes a busy computer longer.
    await page.waitForTimeout(2500);
    ok("also while a page is open there", (await t.button("Terminal").getAttribute("aria-pressed")) === "true");
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("write_session", { sessionId: "s3", data: "\x1b" }));
    ok("the chat is back after it", await until(async () => (await t.button("Chat").getAttribute("aria-pressed")) === "true", 5));
  }),
  test("usage", { settings: { showUsage: true }, setup: `const at = Math.floor(Date.now() / 1000); const l = (minutes, used_percent, ends = 7200) => ({ minutes, used_percent, resets_at: at + ends }); window.__demo.usage = [{ cli: "claude", at, limits: [l(300, 31), l(10080, 85)] }, { cli: "codex", at, limits: [l(10080, 12)] }, { cli: "omp", provider: "anthropic", at, limits: [l(300, 40, 9000), l(10080, 62, 90000)] }, { cli: "omp", provider: "openai-codex", at, limits: [l(300, 9, 9000), l(10080, 20, 90000)] }]; window.__demo.metas[2].command = "copilot";` }, async (t) => {
    const { page, ok } = t;
    const meters = page.getByRole("meter");
    ok("every subscription is shown", await until(async () => (await meters.count()) === 7), await meters.count());
    ok("omp names whose it is", await page.getByRole("meter", { name: /omp · Codex/ }).first().isVisible());
    await t.button("Show Copilot usage").click();
    ok("it asks first", (await page.getByRole("alertdialog").isVisible()) && (await t.calls("show_copilot_usage")).length === 0);
    
    await t.button("Turn on").click();
    ok("then turns it on", await until(async () => (await t.calls("show_copilot_usage")).length === 1 && (await page.getByText("Show Copilot usage").count()) === 0));
    ok("and says from when it is shown", await until(() => page.getByText("Shown from the next Copilot task").isVisible()));
    await t.look("usage");
  }),
  // A company often has a plan without a limit. Copilot then writes no figure.
  ...["ko", "en"].map((lang) => {
    const ko = lang === "ko";
    return test(`usage-window-${lang}`, { lang, settings: { showUsage: true }, setup: `const now = Date.now(), at = Math.floor(now / 1000), day = 86400000; const l = (minutes, used_percent, ends) => ({ minutes, used_percent, resets_at: at + ends });
      window.__demo.usage = [{ cli: "claude", at: at - 60, limits: [l(300, 92, 4320), l(10080, 61, 266400)] }, { cli: "codex", at: at - 60, limits: [l(300, 24, 13200), l(10080, 38, 439200)] }];
      window.__demo.work = { since: now - 80 * day, hours: Array.from({ length: 80 }, (_, i) => ({ at: now - i * day, cli: ["claude", "codex", "omp"][i % 3], turns: (i * 7) % 11, usd: i % 3 === 1 ? 0 : 1.5 })) };` }, async (t) => {
      await t.page.getByRole("button", { name: ko ? "사용량 자세히 보기" : "Show usage in detail" }).click();
      const box = t.page.getByRole("dialog");
      await box.waitFor();
      t.ok("the amount is of all CLIs in Reynr", await until(async () => /Reynr/.test(await box.innerText()) && (await box.innerText()).includes("$30.00")), await box.innerText());
      t.ok("it says which CLI gives no amount", (await box.innerText()).includes(ko ? "빠진 CLI: Codex CLI." : "no amount was reported: Codex CLI."), await box.innerText());
      t.ok("the limit that is nearest comes first", /92%/.test((await box.innerText()).split(ko ? "구독 한도" : "Subscription limits")[0]));
      t.ok("each limit has its line", (await box.getByRole("meter").count()) === 4);
      const days = await box.locator("[data-level]").evaluateAll((all) => all.map((e) => ({ level: Number(e.dataset.level), width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height })));
      t.ok("the year has a square for each day", days.length > 364 && days.length <= 371 && days.every((d) => d.width > 6 && Math.abs(d.width - d.height) < 1), [days.length, days[0]]);
      t.ok("only days with work are filled", days.slice(0, 280).every((d) => d.level === 0) && days.slice(-80).filter((d) => d.level > 0).length > 60);
      const inside = await box.evaluate((e) => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight]);
      t.ok("all of it fits", inside[0] <= 0 && inside[1] <= 0, inside);
      await t.page.waitForTimeout(300);
      await t.look("open");
      await t.page.keyboard.press("Escape");
      t.ok("Esc closes it", await until(async () => (await box.count()) === 0));
    });
  }),
  // A new user has no limits and no work yet.
  test("usage-window-empty", { lang: "ko" }, async (t) => {
    await t.page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await t.page.getByRole("dialog").locator("input").fill("사용량");
    await t.page.keyboard.press("Enter");
    const box = t.page.getByRole("dialog");
    t.ok("it says that there is nothing yet", await until(async () => /한도가 아직 없습니다/.test(await box.innerText()) && /다음 지시부터 기록합니다/.test(await box.innerText())), await box.innerText().catch(() => ""));
    await t.look("open");
  }),
  ...[["wide", 1440], ["narrow", 1000]].map(([size, width]) =>
    test(`box-facts-${size}`, { lang: "ko", width, setup: `window.__demo.model = "Opus 5.6 · high"; window.__demo.meter = { claude: { percent: 42.4, usd: 1.84 } };` }, async (t) => {
      await chat(t, KO);
      const pane = t.page.locator('[data-session-pane="s3"]');
      const meter = pane.locator("[data-meter]"), place = pane.locator("[data-place]");
      await meter.waitFor();
      t.ok("it says how full the conversation is", (await meter.innerText()).includes("42%"), await meter.innerText());
      t.ok("what does not fit is still said at the mouse", /\$1\.84/.test(await meter.getAttribute("title")) && /구독/.test(await meter.getAttribute("title")));
      if (size === "wide") t.ok("the branch and the changed files are there", await until(async () => /main\s*\+\d/.test(await place.innerText())), await place.innerText());
      const row = pane.locator(".reynr-composer .reynr-btn-primary").last().locator("..");
      const edges = await row.evaluate((e) => [e.scrollWidth - e.clientWidth, Math.max(...[...e.children].map((c) => c.getBoundingClientRect().height))]);
      t.ok("the row stays one line", edges[0] <= 0 && edges[1] <= 33, edges);
      if (size === "wide") t.ok("folder and cost are shown", (await place.innerText()).includes("shop") && (await meter.innerText()).includes("$1.84"));
      await t.look("box");
    })
  ),
  // The line of what the agent does is not shown in the chat. It took its room all the same, and its cards even more.
  ...["idle", "helpers"].map((kind) =>
    test(`box-low-${kind}`, { lang: "ko", settings: { showActivity: true }, width: 1440, setup: `window.__demo.model = "Opus 5.6 · high"; window.__demo.meter = { claude: { percent: 62, usd: 589.08 } };${kind === "helpers" ? ` window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__demo.talk = [{ prompt: "Where is it?", reply: "", at, ended: null, from: 0, tools: 1, steps: [{ kind: "agent", label: "Look around", detail: null, at, ended: at, failed: false }], helpers: [{ id: "h1", name: "Look around", role: "Explore", model: null, tools: 2, done: true, at, ended: at, steps: [] }] }];` : ""}` }, async (t) => {
      await chat(t, KO, kind === "helpers" ? "working" : undefined);
      await t.page.waitForTimeout(1800);
      const box = t.page.locator('[data-session-pane="s3"] .reynr-composer');
      const size = await box.evaluate((e) => {
        const bar = [...document.querySelectorAll("button")].find((b) => /빠른 지시/.test(b.textContent));
        return { below: bar.getBoundingClientRect().top - e.getBoundingClientRect().bottom, terminal: e.closest("[data-session-pane]").querySelector(".xterm").getBoundingClientRect().height };
      });
      t.ok("the box stands right above the quick requests", size.below > 0 && size.below <= 24, size);
      await t.look("box");
    })
  ),
  // As in the user's picture: a long branch, a mode and a suggestion in one line. The model was cut to "Opus 5.6 · …".
  ...[1440, 1240, 1000].map((width) =>
    test(`box-full-${width}`, { lang: "ko", width, setup: `window.__demo.model = "Opus 5.6 · high"; window.__demo.meter = { claude: { percent: 62, usd: 589.08 } }; window.__demo.branch = "docs/remove-the-old-name-everywhere"; window.__demo.screens.s3 += '${"─".repeat(40)}\\r\\n❯ \x1b[7mr\x1b[27m\x1b[2mun the tests\x1b[0m\\r\\n${"─".repeat(40)}\\r\\n  ⏵⏵ auto mode on (shift+tab to cycle)\\r\\n';` }, async (t) => {
      await chat(t, KO);
      const pane = t.page.locator('[data-session-pane="s3"]');
      await pane.getByRole("button", { name: "Tab으로 채우기" }).waitFor();
      await pane.locator("[data-meter]").waitFor();
      await t.page.waitForTimeout(300);
      const names = await pane.locator(".reynr-composer .reynr-icon-btn .truncate").evaluateAll((all) => all.map((e) => ({ text: e.textContent, cut: e.scrollWidth - e.clientWidth })));
      // What is on the first line, which is the one that is seen.
      const seen = await pane.locator("[data-place]").evaluate((e) => [...e.querySelectorAll("[data-branch], [data-project]")].filter((c) => c.getBoundingClientRect().top < e.getBoundingClientRect().bottom - 4).map((c) => Object.keys(c.dataset)[0]));
      if (width === 1440) t.ok("the branch is there, shorter", seen.includes("branch"), seen);
      if (width > 1000) t.ok("the model and the mode are not cut", names.length === 2 && names.every((n) => n.cut <= 0), names);
      const row = await pane.locator(".reynr-composer .reynr-btn-primary").last().locator("..").evaluate((e) => {
        const all = [...e.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
        return { out: e.scrollWidth - e.clientWidth, over: all.slice(1).filter((r, i) => r.left < all[i].right - 1).length, high: Math.max(...all.map((r) => r.height)) };
      });
      t.ok("nothing in the line lies over another", row.out <= 0 && row.over === 0 && row.high <= 33, row);
      await t.look("box");
    })
  ),
  // Codex gives no amount, and the box must not make one up.
  test("box-facts-unknown", { lang: "ko" }, async (t) => {
    await chat(t, KO);
    const pane = t.page.locator('[data-session-pane="s3"]');
    await pane.locator("[data-place]").waitFor();
    await t.page.waitForTimeout(600);
    t.ok("nothing is shown that the CLI does not say", (await pane.locator("[data-meter]").count()) === 0);
  }),
  test("usage-no-limit", { settings: { showUsage: true }, setup: `localStorage.setItem("reynr.copilotPlan.v1", JSON.stringify({ used: "no limit", at: Date.now() / 1000 })); localStorage.setItem("reynr.copilotUsageShown.v1", JSON.stringify({ asked: true })); window.__demo.usage = []; window.__demo.metas[2].command = "copilot";` }, async (t) => {
    const { page, ok } = t;
    ok("it says that there is no limit", await until(() => page.getByText("No limit", { exact: true }).isVisible()));
    ok("and nothing else", (await page.getByRole("meter").count()) === 0 && (await page.getByText(/Show Copilot usage|next Copilot task/).count()) === 0);
    await t.look("usage-no-limit");
  }),

  // omp writes its figures down once an hour, so they fall behind for the same subscription.
  test("usage-same", { settings: { showUsage: true }, setup: `const at = Math.floor(Date.now() / 1000); const l = (minutes, used_percent, ends) => ({ minutes, used_percent, resets_at: at + ends }); window.__demo.usage = [{ cli: "claude", at, limits: [l(300, 59, 7200), l(10080, 60, 90000)] }, { cli: "omp", provider: "anthropic", at: at - 3000, limits: [l(300, 28, 7230), l(10080, 57, 90030)] }];` }, async (t) => {
    const { page, ok } = t;
    const said = () => page.getByRole("meter").evaluateAll((all) => all.map((m) => m.getAttribute("aria-valuenow")).join());
    ok("omp shows the same as Claude Code", await until(async () => (await said()) === "59,60,59,60"), await said());
  }),
  test("shell-folders", { setup: `for (const [i, f] of ["shop", "docs"].entries()) { const q = structuredClone(window.__demo.metas[2]); q.session_id = "q" + i; q.project_id = "__kitdeck_quick_chat__"; q.title = "Shell"; q.command = null; q.cwd = "/Users/me/projects/" + f; q.status.status = "idle"; window.__demo.metas.push(q); } for (const [i, c, n] of [[2, "claude", "Claude Code"], [3, "codex", "Codex CLI"]]) { const q = structuredClone(window.__demo.metas[2]); q.session_id = "q" + i; q.project_id = "__kitdeck_quick_chat__"; q.title = n; q.command = c; q.cwd = i === 2 ? "/Users/me/projects/blog" : "/Users/me"; q.status.status = "idle"; window.__demo.metas.push(q); }` }, async (t) => {
    const { page, ok } = t;
    ok("so do agents", /blog\s*Claude Code/.test(await t.row("q2").innerText()) && /Home folder\s*Codex CLI/.test(await t.row("q3").innerText()), await t.row("q2").innerText());
    await t.row("q0").click();
    ok("shells go by their folder", /shop/.test(await t.row("q0").innerText()) && /docs/.test(await t.row("q1").innerText()));
    ok("the title bar shows the path", await until(() => page.getByText("Shell · ~/projects/shop").isVisible()));
    await t.look("shell-folders");
    await page.evaluate(() => { window.__demo.metas.find((m) => m.session_id === "q0").folder = "/Users/me/projects/shop/src"; });
    ok("and follows cd", await until(() => page.getByText("Shell · ~/projects/shop/src").isVisible(), 6));
  }),

  // Claude Code lists the commands above its box when it has the whole screen. While it works only the slash is typed.
  test("slash-full-screen", { setup: `const line = "─".repeat(60); let text = ""; const all = ["add-dir", "compact", "mobile", "model"];
    const draw = () => { if (window.__broken) return "\\x1b[2J\\x1b[Hsomething else"; const list = text.startsWith("/") ? all.filter((c) => c.startsWith(text.slice(1))) : []; return "\\x1b[2J\\x1b[H❯ hello\\r\\n\\r\\n⏺ Hi\\r\\n\\r\\n" + list.map((c, i) => (i ? "    /" : "  ❯ /") + c.padEnd(20) + "About " + c + "\\r\\n").join("") + line + "\\r\\n❯ " + text + "\\r\\n" + line + "\\r\\n  auto mode on"; };
    window.__demo.screens.s3 = draw(); window.__typed = () => text; window.__keys = "";
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "write_session" && a.sessionId === "s3" && !a.data.startsWith("\\x1b[?")) { window.__keys += a.data; for (const k of a.data.match(/\\x1b\\[.|./gs) ?? []) if (k === "\\x7f") text = text.slice(0, -1); else if (k.length === 1) text += k; setTimeout(() => window.__demo.out("s3", draw()), 20); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const options = async () => (await page.getByRole("option").allInnerTexts()).map((o) => o.trim().split("\n")[0]);
    await box.click();
    await box.pressSequentially("/mo", { delay: 60 });
    ok("reads the list above the box", await until(async () => (await options()).join() === "/mobile,/model"), await options());
    await box.fill("");
    await until(() => page.evaluate(() => window.__typed() === ""));
    await page.evaluate(() => { window.__keys = ""; window.__demo.status("s3", "working"); });
    await box.pressSequentially("/mo", { delay: 60 });
    ok("lists them while the agent works", await until(async () => (await options()).join() === "/mobile,/model", 6), await options());
    ok("types only the slash then", await page.evaluate(() => /^(\/|\x7f|\x1b\[B)*$/.test(window.__keys)), await page.evaluate(() => JSON.stringify(window.__keys)));
    await box.fill("");
    await page.waitForTimeout(400);
    // A redraw of the made-up terminal that comes late must not put the box back.
    await page.evaluate(() => { window.__demo.status("s3", "done"); window.__broken = true; window.__demo.out("s3", "\x1b[2J\x1b[Hsomething else"); });
    await page.waitForTimeout(300);
    await box.pressSequentially("/m", { delay: 60 });
    ok("says why there is no list", await until(() => page.getByRole("status").filter({ hasText: "couldn't be read" }).isVisible(), 6));
  }),

  test("new-task", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__tries = 0; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") return null; if (c === "spawn_session") { window.__sid = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; return null; } if (a?.sessionId && a.sessionId === window.__sid) { if (c === "prompt_session") { window.__tries++; if (!window.__ready) throw "reynr:prompt-unknown"; window.__sent = a.text; return null; } } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    ok("opens as a chat", await until(() => box.isVisible()));
    ok("nothing sends the user to the terminal", (await page.getByRole("button", { name: "Go to the terminal" }).count()) === 0);
    ok("with the cursor in the box", await until(() => box.evaluate((e) => e === document.activeElement)));
    const line = "─".repeat(40);
    await page.evaluate(() => window.__demo.out(window.__sid, "\x1b[2J\x1b[H Trust this folder?\r\n ❯ No, exit\r\n   Yes, I trust this folder"));
    ok("a question before the first message is shown in the terminal", await until(async () => !(await box.isVisible())));
    await page.evaluate((l) => window.__demo.out(window.__sid, "\x1b[2J\x1b[H" + l + "\r\n❯ \r\n" + l), line);
    ok("and the chat comes back after it", await until(() => box.isVisible()));
    await page.waitForTimeout(300);
    await page.keyboard.type("first words");
    await page.keyboard.press("Enter");
    ok("waits for the agent to start", await until(() => page.getByRole("status").filter({ hasText: "is starting" }).isVisible()));
    await page.evaluate(() => { window.__ready = true; });
    ok("and sends it then", await until(async () => (await page.evaluate(() => window.__sent)) === "first words"), await page.evaluate(() => window.__tries));
  }),
  test("first-waits", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; const line = "─".repeat(60); const show = (s) => window.__demo.out(window.__sid, "\\x1b[2J\\x1b[H" + line + "\\r\\n" + s); window.__sent = []; window.__asks = () => show(" Make auto mode your default permission mode?\\r\\n\\r\\n ❯ Yes, set auto mode as my default permission mode\\r\\n   No, keep manual mode\\r\\n\\r\\n enter to confirm · esc to decline"); window.__box = () => show("❯ \\r\\n" + line); window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") return null; if (c === "spawn_session") { window.__sid = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; return null; } if (a?.sessionId && a.sessionId === window.__sid) { if (c === "prompt_session") { window.__sent.push(a.text); return null; } } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await until(() => box.isVisible());
    await page.evaluate(() => window.__asks());
    await page.waitForTimeout(700);
    await box.fill("first words");
    await box.press("Enter");
    ok("says that it waits for the answer", await until(() => page.getByRole("status").filter({ hasText: "once you have answered" }).isVisible()));
    await page.waitForTimeout(900);
    ok("nothing goes into the question", (await page.evaluate(() => window.__sent.length)) === 0);
    await box.fill("other words");
    await page.evaluate(() => window.__box());
    ok("sends what is written once it is answered", await until(async () => (await page.evaluate(() => window.__sent.join())) === "other words"), await page.evaluate(() => window.__sent));
    await page.waitForTimeout(900);
    ok("and only once", (await page.evaluate(() => window.__sent.length)) === 1);
    ok("the box is empty then", (await box.inputValue()) === "");
  }),

  // omp shows its box a while before it takes anything. What the list of commands wrote into the box
  // while a command waited there was in the way of that command, which was then never sent.
  test("command-waits", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__box = ""; window.__sent = []; window.__late = ""; let sid, ready = false, waiting = false; const draw = () => window.__demo.out(sid, "\\x1b[2J\\x1b[H π > ⬢ Fake > app ─0.0%─\\r\\n╰─ " + window.__box); window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") return null; if (c === "spawn_session") { sid = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; setTimeout(() => { ready = true; draw(); }, 2500); return null; } if (a?.sessionId && a.sessionId === sid) { if (c === "write_session") { if (waiting && /[^\\x7f]/.test(a.data)) window.__late += a.data; for (const ch of a.data) window.__box = ch === "\\x7f" ? window.__box.slice(0, -1) : window.__box + ch; if (ready) draw(); return null; } if (c === "prompt_session") { if (window.__box) throw "reynr:prompt-draft"; window.__sent.push(a.text); return null; } } return quick(c, a, ...r); }; window.__waiting = () => (waiting = true);` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /omp/i }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await until(() => box.isVisible());
    await box.pressSequentially("/model", { delay: 20 });
    await box.press("Enter");
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__waiting());
    ok("it is sent once omp is ready", await until(async () => (await page.evaluate(() => window.__sent.join())) === "/model", 9), await page.evaluate(() => [window.__sent, window.__box]));
    ok("nothing was written into its box meanwhile", (await page.evaluate(() => window.__late)) === "", await page.evaluate(() => window.__late));
  }),

  // When the CLI asks something just as a message was typed, its Enter waits for the answer. The next
  // message must wait for that one, and not take it for something the user left in the terminal.
  test("second-message", { setup: `window.__demo.metas[2].status.status = "working"; const line = "─".repeat(60); let box = "", sends = 0; window.__sent = [];
    const draw = (q) => window.__demo.out("s3", "\\x1b[2J\\x1b[H" + (q ? " Do you want to proceed?\\r\\n ❯ 1. Yes\\r\\n   2. No\\r\\n\\r\\n Esc to cancel" : line + "\\r\\n❯ " + box + "\\r\\n" + line));
    window.__box = (text, q) => { box = text; draw(q); };
    const quick = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "prompt_session") { if (box) throw "reynr:prompt-draft"; window.__sent.push(a.text); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const sent = () => page.evaluate(() => window.__sent.join());
    const draft = page.getByRole("status").filter({ hasText: "unsent text" });
    await page.evaluate(() => window.__box(""));
    await page.waitForTimeout(200);
    await box.fill("first");
    await box.press("Enter");
    ok("the first is sent", await until(async () => (await sent()) === "first", 5), await sent());
    await page.evaluate(() => window.__box("first", true));
    await page.waitForTimeout(200);
    await page.evaluate(() => window.__box("first"));
    await page.waitForTimeout(200);
    await box.fill("second");
    await box.press("Enter");
    await page.waitForTimeout(1500);
    ok("the second waits while the first is in the box", (await sent()) === "first" && (await draft.count()) === 0, [await sent(), await draft.count()]);
    // Not by a timer: on a slow computer the box was empty before the line above had looked.
    await page.evaluate(() => window.__box(""));
    ok("and is sent after it", await until(async () => (await sent()) === "first,second", 5), await sent());
    await until(async () => (await box.inputValue()) === "", 3);
    await page.evaluate(() => window.__box("mine, not finished"));
    await box.fill("third");
    await box.press("Enter");
    ok("what the user left there is still not sent along", await until(() => draft.isVisible(), 4), await page.getByRole("status").allInnerTexts());
    ok("and the third stays", (await box.inputValue()) === "third" && (await sent()) === "first,second", await sent());
  }),

  // In a narrow pane a CLI cuts off its keys and names, so a command has the terminal behind the chat
  // take its usual size until its list is closed.
  test("list-has-room", { width: 900, setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__sizes = []; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "resize_session" && a.sessionId === "s3") window.__sizes.push([a.cols, a.rows]); if (c === "prompt_session") { setTimeout(() => window.__demo.out("s3", "\\x1b[2J\\x1b[H Select a model\\r\\n ❯ 1. One\\r\\n   2. Two\\r\\n\\r\\n Enter to confirm · Esc to cancel"), 200); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.getByRole("button", { name: EN.chat, exact: true }).filter({ visible: true }).first().click();
    const size = () => page.evaluate(() => window.__sizes[window.__sizes.length - 1] ?? [0, 0]);
    await page.waitForTimeout(700);
    const [narrow] = await size();
    // How many letters fit also depends on how they are drawn, which changes when graphics are lost.
    const room = () => page.locator("[data-session-pane=s3] .xterm").evaluate((e) => e.parentElement.clientWidth);
    const before = await room();
    ok("the terminal is narrow at first", narrow > 0 && narrow < 60, await size());
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("/model x");
    await box.press("Enter");
    ok("it has room while the list is open", await until(async () => { const [c, r] = await size(); return c >= 80 && r >= 28; }), await page.evaluate(() => window.__sizes));
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__demo.out("s3", "\x1b[2J\x1b[H❯ hello\r\n\r\n⏺ Hi\r\n\r\n" + "─".repeat(40) + "\r\n❯ \r\n" + "─".repeat(40) + "\r\n  auto mode on"));
    ok("and is as before once it is closed", await until(async () => (await room()) === before && Math.abs((await size())[0] - narrow) <= 5, 6), [narrow, await size(), before, await room()]);
  }),
  test("list-has-room-lost", { width: 900, setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__sizes = []; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "resize_session" && a.sessionId === "s3") window.__sizes.push([a.cols, a.rows]); if (c === "prompt_session") { setTimeout(() => window.__demo.out("s3", "\\x1b[2J\\x1b[H Select a model\\r\\n ❯ 1. One\\r\\n   2. Two\\r\\n\\r\\n Enter to confirm · Esc to cancel"), 200); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.getByRole("button", { name: EN.chat, exact: true }).filter({ visible: true }).first().click();
    const size = () => page.evaluate(() => window.__sizes[window.__sizes.length - 1] ?? [0, 0]);
    await page.waitForTimeout(700);
    const [narrow] = await size();
    // How many letters fit also depends on how they are drawn, which changes when graphics are lost.
    const room = () => page.locator("[data-session-pane=s3] .xterm").evaluate((e) => e.parentElement.clientWidth);
    const before = await room();
    ok("the terminal is narrow at first", narrow > 0 && narrow < 60, await size());
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("/model x");
    await box.press("Enter");
    ok("it has room while the list is open", await until(async () => { const [c, r] = await size(); return c >= 80 && r >= 28; }), await page.evaluate(() => window.__sizes));
    await page.waitForTimeout(800);
    // The graphics connection is dropped meanwhile, and from then on a letter takes a little more room.
    await page.evaluate(() => [...document.querySelectorAll("[data-session-pane=s3] canvas")].forEach((c) => c.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext()));
    // xterm.js waits three seconds for it to come back.
    ok("the terminal writes its rows as elements then", await until(async () => (await page.locator("[data-session-pane=s3] .xterm-rows").count()) === 1, 10));
    await page.evaluate(() => window.__demo.out("s3", "\x1b[2J\x1b[H❯ hello\r\n\r\n⏺ Hi\r\n\r\n" + "─".repeat(40) + "\r\n❯ \r\n" + "─".repeat(40) + "\r\n  auto mode on"));
    ok("and is as before once it is closed", await until(async () => (await room()) === before && Math.abs((await size())[0] - narrow) <= 5, 6), [narrow, await size(), before, await room()]);
  }),
  // The columns must not depend on how a letter is rounded to pixels, as on a screen that is not Retina.
  test("list-has-room-large", { width: 900, setup: `localStorage.setItem("reynr.settings.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("reynr.settings.v1") ?? "{}"), fontSize: 15, fontFamily: "menlo" })); const quick = window.__TAURI_INTERNALS__.invoke; window.__sizes = []; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "resize_session" && a.sessionId === "s3") window.__sizes.push([a.cols, a.rows]); if (c === "prompt_session") { setTimeout(() => window.__demo.out("s3", "\\x1b[2J\\x1b[H Select a model\\r\\n ❯ 1. One\\r\\n   2. Two\\r\\n\\r\\n Enter to confirm · Esc to cancel"), 200); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await page.getByRole("button", { name: EN.chat, exact: true }).filter({ visible: true }).first().click();
    const size = () => page.evaluate(() => window.__sizes[window.__sizes.length - 1] ?? [0, 0]);
    await page.waitForTimeout(700);
    const [narrow] = await size();
    // How many letters fit also depends on how they are drawn, which changes when graphics are lost.
    const room = () => page.locator("[data-session-pane=s3] .xterm").evaluate((e) => e.parentElement.clientWidth);
    const before = await room();
    ok("the terminal is narrow at first", narrow > 0 && narrow < 60, await size());
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.fill("/model x");
    await box.press("Enter");
    ok("it has room while the list is open", await until(async () => { const [c, r] = await size(); return c >= 80 && r >= 28; }), await page.evaluate(() => window.__sizes));
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__demo.out("s3", "\x1b[2J\x1b[H❯ hello\r\n\r\n⏺ Hi\r\n\r\n" + "─".repeat(40) + "\r\n❯ \r\n" + "─".repeat(40) + "\r\n  auto mode on"));
    ok("and is as before once it is closed", await until(async () => (await room()) === before && Math.abs((await size())[0] - narrow) <= 5, 6), [narrow, await size(), before, await room()]);
  }),

  // A shell that was left can't be used again, so it goes. An agent stays, with its conversation.
  test("shell-exit", { setup: `for (const [i, c] of [[0, null], [1, "claude"]]) { const q = structuredClone(window.__demo.metas[2]); q.session_id = "q" + i; q.project_id = "__kitdeck_quick_chat__"; q.title = c ? "Claude Code" : "Shell"; q.command = c; q.status.status = "idle"; window.__demo.metas.push(q); }` }, async (t) => {
    const { page, ok } = t;
    await t.row("q0").click();
    await page.waitForTimeout(600);
    const exit = (id) => page.evaluate((id) => window.__demo.emit("pty-exit", { session_id: id, code: 0 }), id);
    await exit("q0");
    ok("the shell is gone from the list", await until(async () => (await t.row("q0").count()) === 0));
    await t.row("q1").click();
    await page.waitForTimeout(600);
    await exit("q1");
    await page.waitForTimeout(500);
    ok("an agent stays", (await t.row("q1").count()) === 1);
  }),

  // A list that a command opens is no question before the start, though it looks like one.
  // A task that was moved or opened again has its conversation at once, but its CLI is still starting.
  test("reopened", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__tries = 0; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "spawn_session") { window.__sid = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; return null; } if (c === "prompt_session") { if (++window.__tries < 4) throw "reynr:prompt-shell"; window.__sent = a.text; return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.waitFor();
    await page.locator(".reynr-chat article").filter({ visible: true }).first().waitFor();
    await box.fill("go on");
    await box.press("Enter");
    ok("the first message waits for the CLI", await until(async () => (await page.evaluate(() => window.__sent)) === "go on"), await page.evaluate(() => window.__tries));
    ok("without an error", (await page.getByRole("button", { name: "Go to the terminal" }).count()) === 0);
  }),
  test("new-command", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__tries = 0; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") return null; if (c === "spawn_session") { window.__sid = JSON.stringify(a).match(/sess-[a-z0-9-]+/)[0]; return null; } if (a?.sessionId && a.sessionId === window.__sid) { if (c === "prompt_session") { window.__tries++; if (!window.__ready) throw "reynr:prompt-unknown"; window.__sent = a.text; return null; } } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: /New task/i }).first().click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.locator(".reynr-btn-primary").last().click();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    await box.waitFor();
    const line = "─".repeat(40);
    const show = (text) => page.evaluate((x) => window.__demo.out(window.__sid, "\x1b[2J\x1b[H" + x), text);
    await show(`${line}\r\n❯ \r\n${line}`);
    await page.evaluate(() => { window.__ready = true; });
    await page.waitForTimeout(600);
    await box.fill("/model");
    await box.press("Escape");
    await box.press("Enter");
    await until(async () => (await page.evaluate(() => window.__sent)) === "/model");
    await show(" Select a model\r\n ❯ 1. One\r\n   2. Two\r\n\r\n Enter to confirm · Esc to cancel");
    const open = page.getByRole("status").filter({ hasText: "is open in the terminal" });
    // On the Mac that runs the checks it took more than 4 seconds on 2027-01-01, as below.
    const shown = Date.now();
    ok("tells about the list", await until(() => open.isVisible(), 15), { sent: await page.evaluate(() => window.__sent), text: await page.locator("[data-chat]").filter({ visible: true }).innerText().catch(() => "") });
    console.log(`     new-command: told after ${Date.now() - shown} ms`);
    await page.waitForTimeout(1500);
    ok("and still stays in the chat", (await box.isVisible()) && (await open.isVisible()));
    await show(`❯ /model\r\n  ⎿  Set model to One\r\n\r\n${line}\r\n❯ \r\n${line}`);
    // The Mac that runs the checks can be so slow that it takes longer than 4 seconds.
    ok("shows what came of it", await until(() => page.locator("[data-command]").getByText("Set model to One").isVisible(), 15));
  }),

  // Where the settings of the shell are slow, it takes seconds until the CLIs are found.
  test("quick-early", { setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__spawned = 0; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "detect_clis") await new Promise((go) => { if (window.__found) go(); else (window.__go ??= []).push(go); }); if (c === "spawn_session") { window.__spawned++; return null; } return quick(c, a, ...r); };` }, async ({ page, ok }) => {
    const icon = page.locator("aside button").filter({ has: page.locator("svg") }).and(page.locator('[aria-label*="Codex"]')).first();
    ok("the icon is there", await until(() => icon.isVisible(), 5));
    ok("it does not offer to install what was not looked for yet", !/Install/.test(await icon.getAttribute("aria-label")), await icon.getAttribute("aria-label"));
    await icon.click({ force: true, timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(500);
    ok("and a press opens no window for that", (await page.locator(".reynr-overlay").count()) === 0);
    await page.evaluate(() => { window.__found = true; window.__go.forEach((go) => go()); });
    ok("then it asks Codex", await until(async () => /^Ask/.test(await icon.getAttribute("aria-label")), 5), await icon.getAttribute("aria-label"));
    await icon.click({ timeout: 2000 }).catch(() => {});
    ok("with one press", await until(async () => (await page.evaluate(() => window.__spawned)) === 1, 5), await page.evaluate(() => window.__spawned));
  }),

  // Nothing was asked yet, so nothing can be lost.
  test("quick-fresh", { lang: "ko", setup: `const quick = window.__TAURI_INTERNALS__.invoke; window.__spawned = []; window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => { if (c === "read_replies") return null; if (c === "spawn_session") { window.__spawned.push(JSON.stringify(a)); return null; } return quick(c, a, ...r); };` }, async (t) => {
    const { page, ok } = t;
    await page.locator("aside").first().getByRole("button", { name: "Claude에게 바로 질문" }).click();
    const box = page.locator(".reynr-composer textarea").filter({ visible: true });
    await box.waitFor();
    await box.fill("먼저 적은 글");
    const id = await page.evaluate(() => window.__spawned.at(-1).match(/sess-[a-z0-9-]+/)[0]);
    // Looking at the terminal, or a command that opens a list, makes it no less new.
    await t.button("터미널").click();
    await t.button("채팅").click();
    await box.waitFor();
    await t.drag(id, "p2", { drop: false });
    const row = await t.row("p2").boundingBox();
    await page.mouse.move(row.x + 60, row.y + 14, { steps: 3 });
    await page.mouse.up();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    ok("does not warn", (await dialog.getByRole("alert").count()) === 0 && !(await dialog.innerText()).includes("찾지 못해"), await dialog.innerText());
    await dialog.getByRole("button", { name: "옮기기", exact: true }).click();
    ok("starts it in the project", await until(() => page.evaluate(() => window.__spawned.length === 2 && window.__spawned[1].includes("docs"))), await page.evaluate(() => window.__spawned));
    ok("as a chat with what was written", await until(async () => (await box.inputValue()) === "먼저 적은 글"));
  }),

  test("table", { setup: `window.__demo.talk = [{ prompt: "List", reply: "| | What | How | Good when |\\n|---|---|---|---|\\n| 18 | Tell the agent about it | " + "Have a file changed and undo it, then press the button below the answer. ".repeat(3) + " | " + "Text with the file name is in the box, and it is shown in the chat as well. ".repeat(3) + " |", at: new Date(1767000000000).toISOString(), ended: new Date(1767000060000).toISOString(), tools: 0, steps: [], helpers: [], from: 0 }];` }, async (t) => {
    await t.row("s3").click();
    await t.button("Chat").click();
    const cell = t.page.locator(".reynr-prose td").first();
    await cell.waitFor();
    const lines = await cell.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; });
    t.ok("a number stays on one line", lines === 1, lines);
  }),

  // Pasted lines make the box higher, and sending them makes it low again.
  test("chat-paste-end", { setup: `const at = new Date().toISOString(); window.__demo.talk = [{ prompt: "Sort them", reply: Array(60).fill("Text").join("\n\n"), at, ended: at, tools: 0, steps: [], helpers: [], from: 0 }]; window.__demo.metas[2].status.status = "working";`.replaceAll("\n", "\\n") }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    const box = page.locator(".reynr-composer textarea").filter({ visible: true }).first();
    await box.waitFor();
    await page.waitForTimeout(1500);
    await page.locator(".reynr-chat").hover();
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(700);
    const left = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return b.scrollHeight - b.scrollTop - b.clientHeight; });
    ok("was read further up", (await left()) > 300, await left());
    await box.fill(Array.from({ length: 12 }, (_, i) => "line " + i).join("\n"));
    await page.waitForTimeout(200);
    await box.press("Enter");
    await page.waitForTimeout(900);
    ok("goes to the end when it is sent", (await left()) < 3, await left());
    await t.button("Terminal").click();
    await page.waitForTimeout(300);
    await t.button("Chat").click();
    await page.waitForTimeout(700);
    ok("and is still there after a look at the terminal", (await left()) < 3, await left());
  }),

  // Sent while it worked, the next message takes over at once. Stopped with Esc, it ends earlier.
  test("went-on", { setup: `const T = (s) => new Date(1767000000000 + s * 1000).toISOString(); const turn = (prompt, at, ended, reply, from) => ({ prompt, reply, at: T(at), ended: T(ended), tools: 1, steps: [], helpers: [], from });
    window.__demo.talk = [turn("Stopped one", 0, 10, "", 0), turn("Left one", 60, 90, "", 100), turn("Next one", 90.03, 99, "Fine", 200), { ...turn("Cut one", 120, 130, "Only the sta", 300), cut: true }, turn("After it", 130.2, 140, "Done", 400)];` }, async (t) => {
    await t.row("s3").click();
    await t.button("Chat").click();
    const turn = (text) => t.page.locator(".reynr-chat article").filter({ hasText: text });
    await turn("Next one").waitFor();
    const [stopped, left] = [await turn("Stopped one").innerText(), await turn("Left one").innerText()];
    t.ok("one left for the next message says so", left.includes("Went on with the message below") && !left.includes("without an answer"), left);
    t.ok("one that was stopped still says that", stopped.includes("Ended without an answer"), stopped);
    t.ok("a cut answer says so, a whole one does not", (await turn("Cut one").innerText()).includes("Stopped here") && !(await turn("Next one").innerText()).includes("Stopped here"));
    t.ok("an answered one says neither", !/Went on|without/.test(await turn("Next one").innerText()));
  }),

  // Taken up while a question was open, the next message shares the record of the work.
  test("went-on-changes", { setup: `const D = window.__demo, from = Date.now() - 6e5, T = (s) => new Date(from + s * 1000).toISOString(); D.metas[2].status.status = "done";
    const turn = (prompt, at, ended, reply, n) => ({ prompt, reply, at: T(at), ended: T(ended), tools: 1, steps: [], helpers: [], from: n });
    D.talk = [turn("Write a line", 0, 2, "", 0), turn("Hello", 2.3, 24, "Written", 100)]; const base = D.turns[0];
    D.turns = [{ ...structuredClone(base), id: "one", commit: "one", ref_name: "refs/reynr/turns/one", created_at: Math.floor(from / 1000) + 24, turn: { ...base.turn, session: "s3", together: [], started_ms: from + 300, ended_ms: from + 24000 } }];` }, async (t) => {
    await chat(t, EN);
    const cards = (text) => t.page.locator(".reynr-chat article").filter({ hasText: text }).getByRole("region", { name: "Files this task changed" });
    t.ok("the changes are below the last message", await until(async () => (await cards("Hello").count()) === 1, 5));
    await t.page.waitForTimeout(3000);
    t.ok("and only there", (await cards("Write a line").count()) === 0 && (await cards("Hello").count()) === 1);
    // The file tree shows an undo at once, not with its next look around.
    await t.page.evaluate(() => { const quick = window.__TAURI_INTERNALS__.invoke; window.__looks = 0; window.__TAURI_INTERNALS__.invoke = async (c, ...a) => { if (c === "list_project_files") window.__looks = window.__looks || Date.now(); if (c === "git_undo_turn") { window.__looks = 0; window.__undone = Date.now(); return { conflicts: [], undone: 1, ref_name: "refs/reynr/turns/back" }; } return quick(c, ...a); }; });
    await t.page.getByRole("button", { name: "Files", exact: true }).first().click().catch(() => {});
    // Just after one of its regular looks, so that the next one is not taken for it.
    await t.page.evaluate(() => { window.__looks = 0; });
    await until(() => t.page.evaluate(() => window.__looks), 7);
    await t.page.waitForTimeout(300);
    await cards("Hello").getByRole("button", { name: "Undo only this" }).click();
    await until(() => t.page.evaluate(() => window.__looks && window.__undone), 6);
    const looked = await t.page.evaluate(() => window.__looks - window.__undone);
    t.ok("the file tree looks again after an undo", looked >= 0 && looked < 900, looked);
  }),

  // The box grows while something long is written. What was in view at the end stays there.
  test("box-grows", { setup: `window.__demo.metas[2].status.status = "done"; const T = (s) => new Date(1767000000000 + s * 1000).toISOString();
    window.__demo.talk = Array.from({ length: 8 }, (_, i) => ({ prompt: "Question " + i, reply: "Answer " + i + "\\n\\nMore words", at: T(i * 100), ended: T(i * 100 + 9), tools: 0, steps: [], helpers: [], from: i * 100 }));` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    await page.getByText("Answer 7").waitFor();
    await page.waitForTimeout(600);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const left = () => page.evaluate(() => { const c = [...document.querySelectorAll(".reynr-chat")].find((e) => e.clientHeight); return Math.round(c.scrollHeight - c.scrollTop - c.clientHeight); });
    ok("it is at its end", (await left()) <= 3, await left());
    await box.click();
    for (let i = 0; i < 6; i++) { await box.pressSequentially("line " + i); await box.press("Shift+Enter"); }
    await page.waitForTimeout(300);
    ok("and stays there while the box grows", (await left()) <= 3, await left());
    // The box is measured with each letter. The chat must not move with that, not even for a moment.
    const moves = await page.evaluate(async () => {
      const chat = [...document.querySelectorAll(".reynr-chat")].find((e) => e.clientHeight);
      const seen = [];
      const note = () => seen.push(Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight));
      chat.addEventListener("scroll", note);
      for (const letter of "several letters") {
        document.execCommand("insertText", false, letter);
        await new Promise((r) => setTimeout(r));
        note();
        await new Promise((r) => requestAnimationFrame(r));
        note();
      }
      chat.removeEventListener("scroll", note);
      return seen.filter((px) => px > 3);
    });
    ok("no letter moves it", moves.length === 0, moves);
    await box.fill("");
    await page.waitForTimeout(300);
    ok("and when it is small again", (await left()) <= 3, await left());
    // Further up, the place of the reader is kept.
    await page.locator(".reynr-chat").filter({ visible: true }).hover();
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(500);
    const y = () => page.getByText("Answer 5").evaluate((e) => Math.round(e.getBoundingClientRect().top));
    const before = await y();
    await box.fill("a\nb\nc\nd\ne");
    await page.waitForTimeout(300);
    ok("further up nothing moves", Math.abs((await y()) - before) <= 2, [before, await y()]);
  }),

  // Too narrow for side by side, a split to the right is drawn below. It says so, once.
  test("split-narrow", { width: 900 }, async (t) => {
    const { page, ok } = t;
    const said = page.getByText("Split below, as there is little room");
    const apart = () => page.evaluate(() => { const [a, b] = [...document.querySelectorAll("[data-session-pane]")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0).map((e) => e.getBoundingClientRect()); return a && b ? (Math.abs(a.top - b.top) < 3 ? "right" : "below") : "one"; });
    await t.row("s1").click();
    await t.row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open on the right" }).click();
    ok("it is below", await until(async () => (await apart()) === "below"), await apart());
    ok("and that is said", await until(async () => (await said.count()) === 1), await said.count());
    await page.setViewportSize({ width: 1500, height: 780 });
    ok("with more room it is on the right", await until(async () => (await apart()) === "right"), await apart());
    await said.waitFor({ state: "detached", timeout: 12000 });
    await page.setViewportSize({ width: 900, height: 780 });
    await until(async () => (await apart()) === "below");
    await page.waitForTimeout(500);
    ok("it is not said again for the same split", (await said.count()) === 0);
  }),

  test("split-wide", { width: 1500 }, async (t) => {
    await t.row("s1").click();
    await t.row("s2").click({ button: "right" });
    await t.page.getByRole("menuitem", { name: "Open on the right" }).click();
    await t.page.waitForTimeout(800);
    t.ok("nothing is said with enough room", (await t.page.getByText("Split below").count()) === 0);
  }),

  // Two tasks side by side stay so, whichever is pressed after a look at another project.
  test("split-comes-back", { setup: `window.__demo.metas.push({ ...window.__demo.metas[0], session_id: "s9", project_id: "p2", title: "Elsewhere", cwd: "/Users/me/projects/docs" });` }, async (t) => {
    const { page, ok } = t;
    const shown = () => page.evaluate(() => [...document.querySelectorAll("[data-session-pane]")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0).map((e) => e.dataset.sessionPane).sort().join());
    await t.row("s1").click();
    await t.row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open on the right" }).click();
    ok("two are shown", await until(async () => (await shown()) === "s1,s2"), await shown());
    await t.row("s2").click();
    await page.waitForTimeout(300);
    ok("also after pressing the other", (await shown()) === "s1,s2", await shown());
    if (!(await t.row("s9").count())) await t.row("p2").click();
    await t.row("s9").click();
    ok("another project is alone", await until(async () => (await shown()) === "s9"), await shown());
    await t.row("s1").click();
    ok("both are back", await until(async () => (await shown()) === "s1,s2"), await shown());
  }),

  // An agent works on its own copy, unless the user says otherwise. What the copy lacks is said before it starts.
  test("own-copy", { width: 1400, setup: `window.__demo.own = () => true; window.__demo.files = [];` }, async (t) => {
    const { page, ok } = t;
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    const open = () => page.locator("aside").first().getByRole("button", { name: /^shop: / }).click();
    const own = dialog.getByRole("checkbox", { name: /isolated workspace/ });
    const made = () => t.calls("git_create_worktree");
    const alert = page.getByRole("alertdialog");
    const close = async () => page.locator("[data-session-pane]").filter({ visible: true }).getByRole("button", { name: /^Close Claude Code/ }).click();
    await open();
    ok("an agent starts in its own", await until(() => own.isChecked()));
    ok("nothing is said without changes", (await dialog.getByRole("status").count()) === 0);
    await dialog.getByRole("radio", { name: /Terminal/ }).click();
    ok("a terminal does not", !(await own.isChecked()));
    await dialog.getByRole("radio", { name: /Claude Code/ }).click();
    await dialog.getByRole("button", { name: "Start Task" }).click();
    ok("the copy is made", await until(async () => (await made()).length === 1), await made());
    const spawned = async () => (await t.calls("spawn_session")).at(-1);
    ok("and the agent runs in it", await until(async () => JSON.stringify(await spawned()).includes('"/w/task-7"')), await spawned());
    // Nothing to keep: it goes without a question.
    await close();
    ok("an unused one goes with its task", await until(async () => (await t.calls("git_remove_worktree")).length === 1));
    ok("without a question", (await alert.count()) === 0);

    await page.evaluate(() => { window.__demo.files = undefined; window.__demo.left = { unmerged: true, ignored: ["app.db"] }; });
    await open();
    ok("what it will not see is said", await until(() => dialog.getByRole("status").filter({ hasText: "Uncommitted changes (files: 6)" }).isVisible()), await dialog.innerText());
    await t.look("says");
    await dialog.getByRole("button", { name: "Start Task" }).click();
    await until(async () => (await made()).length === 2);
    await until(() => page.getByRole("button", { name: "Merge", exact: true }).isVisible());
    await close();
    ok("closing asks when work would be left", await until(() => alert.filter({ hasText: "unmerged changes" }).filter({ hasText: "app.db" }).isVisible()));
    await t.look("asks");
    await alert.getByRole("button", { name: "Cancel" }).click();
    ok("cancel keeps it", (await t.calls("git_remove_worktree")).length === 1 && (await page.getByRole("button", { name: "Merge", exact: true }).isVisible()));
    await close();
    await alert.getByRole("button", { name: "Back up and close" }).click();
    ok("and the other closes it", await until(async () => (await t.calls("git_remove_worktree")).length === 2));
    ok("with word of the backup", await until(() => page.getByText("backed up in History").first().isVisible()));

    await open();
    await until(() => own.isChecked());
    await own.uncheck();
    ok("turned off, nothing is said", (await dialog.getByRole("status").count()) === 0);
    await dialog.getByRole("button", { name: "Start Task" }).click();
    ok("it runs in the project", await until(async () => JSON.stringify(await spawned()).includes('"/Users/me/projects/shop"')), await spawned());
    ok("without a copy", (await made()).length === 2);
  }),
  // The same from an empty pane, which has no window of its own.
  test("own-copy-pane", { width: 1500, setup: `window.__demo.own = () => true;` }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await page.locator('[data-session-pane="s1"]').getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("menuitem", { name: "Split into 4" }).click();
    const last = page.locator('[data-empty-pane="3"]');
    await last.getByRole("button", { name: "Codex CLI" }).click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    ok("with changes the window opens, with that agent", await until(() => dialog.getByRole("radio", { name: /Codex CLI/, checked: true }).isVisible()));
    await until(() => dialog.getByRole("status").isVisible());
    await dialog.getByRole("button", { name: "Start Task" }).click();
    ok("and the task comes into the pane that was pressed", await until(async () => (await page.locator('[data-empty-pane="3"]').count()) === 0 && (await page.locator('[data-empty-pane="1"]').count()) === 1));
    await page.evaluate(() => { window.__demo.files = []; });
    await page.locator('[data-empty-pane="1"]').getByRole("button", { name: "Claude Code" }).click();
    ok("without changes it starts at once, in its own copy", await until(async () => (await t.calls("git_create_worktree")).length === 2 && (await page.locator('[data-empty-pane="1"]').count()) === 0));
    ok("no window", (await dialog.count()) === 0);
    await t.look("panes");
    const title = page.locator("[data-session-pane][data-front] button[aria-haspopup=menu]").first();
    ok("the name can be read", (await title.innerText()).includes("Claude Code") && (await title.locator("span").first().evaluate((e) => e.scrollWidth <= e.clientWidth)), await title.innerText());
  }),
  // Tasks of several projects next to each other, and what goes with the one that is used.
  test("panes-four", { width: 1500, setup: `window.__demo.metas.push({ ...window.__demo.metas[0], session_id: "s9", project_id: "p2", title: "Elsewhere", cwd: "/Users/me/projects/docs" });` }, async (t) => {
    const { page, ok } = t;
    const shown = () => page.evaluate(() => [...document.querySelectorAll("[data-session-pane], [data-empty-pane]")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0).map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.sessionPane ?? "?", x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), front: "front" in e.dataset }; }).sort((a, b) => a.y - b.y || a.x - b.x));
    const names = async () => (await shown()).map((p) => p.id).join();
    const front = async () => (await shown()).filter((p) => p.front).map((p) => p.id).join();
    const project = () => page.locator("header").first().innerText();
    const pane = (id) => page.locator(`[data-session-pane="${id}"]`);
    await t.row("s1").click();
    await pane("s1").getByRole("button", { name: "Split", exact: true }).click();
    ok("eight are not offered with little room", (await page.getByRole("menuitem", { name: "Split into 8" }).count()) === 0);
    await page.getByRole("menuitem", { name: "Split into 4" }).click();
    ok("four panes, three of them ask", await until(async () => (await names()) === "s1,?,?,?"), await names());
    await t.look("asks");
    const size = await shown();
    ok("all are of the same size", new Set(size.map((p) => `${Math.round(p.w / 4)}x${Math.round(p.h / 4)}`)).size <= 2 && size[0].y === size[1].y && size[0].x === size[2].x, size);
    await page.locator('[data-empty-pane="3"]').getByRole("button", { name: /docs · Elsewhere/ }).click();
    ok("the one that was pressed shows the task of another project", await until(async () => (await names()) === "s1,?,?,s9"), await names());
    ok("which is in front", (await front()) === "s9" && /docs/.test(await project()), [await front(), await project()]);
    await t.row("s2").click();
    ok("one from the list fills an empty one", await until(async () => (await names()) === "s1,s2,?,s9"), await names());
    await page.locator("[data-empty-pane]").getByRole("button", { name: /shop · Fix checkout error/ }).click();
    ok("all four are taken", await until(async () => (await names()) === "s1,s2,s3,s9"), await names());
    await t.look("full");
    await pane("s9").locator(".xterm").click();
    ok("a press in a pane brings its project", await until(async () => (await front()) === "s9" && /docs/.test(await project())), [await front(), await project()]);
    ok("and moves none of them", (await names()) === "s1,s2,s3,s9", await names());
    ok("the keyboard is in the one that was pressed", await until(() => page.evaluate(() => document.activeElement?.closest("[data-session-pane]")?.dataset.sessionPane === "s9")));
    await pane("s1").locator('button[aria-haspopup="menu"]').first().click();
    await page.getByRole("menuitem", { name: /docs · Elsewhere/ }).click();
    ok("one that is shown already changes places", await until(async () => (await names()) === "s9,s2,s3,s1"), await names());
    const line = page.locator('.reynr-divider-grid[aria-orientation="horizontal"]');
    const at = await line.boundingBox();
    const before = await shown();
    await page.mouse.move(at.x + 60, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 60, at.y + 90, { steps: 4 });
    await page.mouse.up();
    ok("the rows can be resized", await until(async () => (await shown())[0].h > before[0].h + 60), [before, await shown()]);
    await t.row("s2").click();
    await pane("s2").getByRole("button", { name: /^Close Rewrite pricing/ }).click();
    const sure = page.getByRole("button", { name: "End task", exact: true });
    if (await sure.isVisible().catch(() => false)) await sure.click();
    ok("closing one leaves the others", await until(async () => (await names()) === "s9,s3,s1"), await names());
    ok("and the next one is in front", (await front()) === "s3", await front());
    const three = await shown();
    ok("the last one has the whole row", three[2].w > three[0].w + 100, three);
    await pane("s3").getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("menuitem", { name: "Close split" }).click();
    ok("closing the split leaves the one in front", await until(async () => (await names()) === "s3"), await names());
  }),
  test("panes-eight", { width: 2300 }, async (t) => {
    const { page, ok } = t;
    await page.setViewportSize({ width: 2300, height: 1180 });
    await t.row("s1").click();
    await page.locator('[data-session-pane="s1"]').getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("menuitem", { name: "Split into 8" }).click();
    const boxes = () => page.evaluate(() => [...document.querySelectorAll("[data-session-pane], [data-empty-pane]")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().width > 0).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.y)]; }));
    ok("there are eight in two rows", await until(async () => { const b = await boxes(); return b.length === 8 && new Set(b.map((x) => x[1])).size === 2; }), await boxes());
    ok("each can be read", (await boxes()).every(([w]) => w >= 360), await boxes());
    await t.look("eight");
    await page.locator("[data-empty-pane]").first().getByRole("button", { name: "Remove this pane" }).click();
    ok("an empty one can be taken away", await until(async () => (await boxes()).length === 7), await boxes());
  }),
  // What is marked in the chat of another pane stays marked: the press must not move the keyboard away.
  test("panes-mark", { width: 1500 }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    await t.row("s1").click();
    await t.row("s3").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open on the right" }).click();
    const words = page.locator('[data-session-pane="s3"] .reynr-chat article').last().locator("p").filter({ hasText: "All tests pass" }).first();
    await words.waitFor();
    const box = await words.boundingBox();
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    ok("what was marked is still marked", (await page.evaluate(() => String(getSelection()))).length > 3, await page.evaluate(() => String(getSelection())));
    ok("and its pane is in front", (await page.locator('[data-session-pane="s3"][data-front]').count()) === 1);
  }),

  // Next to another task the chat is narrow. What the agent suggests must stay readable.
  test("narrow-suggestion", { width: 900, setup: `window.__demo.screens.s3 += '${"─".repeat(40)}\\r\\n❯ \\x1b[7mr\\x1b[27m\\x1b[2mun the tests\\x1b[0m\\r\\n${"─".repeat(40)}\\r\\n  auto mode on\\r\\n';` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    await t.row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open on the right" }).click();
    const use = page.getByRole("button", { name: "Tab to use" }).filter({ visible: true });
    await use.waitFor();
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const m = await box.evaluate((e) => ({ width: e.clientWidth, card: e.closest(".reynr-card").clientWidth }));
    ok("the message box has room for it", m.width >= 110, m);
    const add = page.getByRole("button", { name: "+ Add" }).filter({ visible: true });
    const cut = await add.evaluate((e) => { const r = e.getBoundingClientRect(), c = e.closest(".reynr-card").getBoundingClientRect(); return { right: Math.round(c.right - r.right), hit: document.elementFromPoint(r.right - 3, r.top + r.height / 2) === e }; });
    ok("a quick prompt can be added without scrolling", cut.right >= 0 && cut.hit, cut);
  }),

  // Stopped by the user, the chat says so at once, not only when the next message comes.
  test("stopped", { setup: `window.__demo.metas[2].status.status = "idle"; const T = (s) => new Date(1767000000000 + s * 1000).toISOString();
    const one = (i, more) => ({ prompt: "Question " + i, reply: "", at: T(i * 100), ended: T(i * 100 + 1), tools: 1, steps: [{ kind: "run", label: "sleep", detail: null, at: T(i * 100), ended: T(i * 100 + 1), failed: false }], helpers: [], from: i * 100, ...more });
    window.__demo.talk = [one(1, { cut: true, stopped: true }), one(2, { cut: true }), one(3, { stopped: true })];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const texts = () => page.locator(".reynr-chat article").allInnerTexts();
    await page.getByText("Question 3").waitFor();
    const all = await texts();
    ok("the first says it was stopped", all[0].includes("You stopped it"), all[0]);
    ok("one that only ended does not", all[1].includes("Ended without an answer"), all[1]);
    ok("the last one says it without a next message", all[2].includes("You stopped it"), all[2]);
  }),

  // A path that was let go over the message box belongs to the text like one that was typed.
  test("path-in-box", {}, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const send = page.getByRole("button", { name: "Send", exact: true }).filter({ visible: true });
    const height = () => box.evaluate((b) => b.offsetHeight);
    const low = await height();
    const drop = async () => {
      const from = await page.getByText("package.json", { exact: true }).filter({ visible: true }).first().boundingBox();
      const to = await box.boundingBox();
      await box.evaluate((b) => {
        window.__carets = [];
        const end = performance.now() + 900;
        const look = () => { window.__carets.push([b.selectionStart, b.value.length, document.activeElement === b].join()); if (performance.now() < end) requestAnimationFrame(look); };
        look();
      });
      await page.mouse.move(from.x + 5, from.y + 5);
      await page.mouse.down();
      await page.mouse.move(to.x + 60, to.y - 60, { steps: 4 });
      await page.mouse.up();
      await until(async () => (await box.inputValue()).includes("package.json"));
      await page.waitForTimeout(900);
      return page.evaluate(() => window.__carets.filter((c, i, all) => c !== all[i - 1]));
    };
    const carets = await drop();
    const written = await box.inputValue();
    ok("the cursor goes behind it at once", carets.every((c) => { const [at, length] = c.split(",").map(Number); return at === length; }), carets);
    ok("it can be sent", await send.isEnabled(), written);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    ok("taken out, there is nothing to send", await until(() => send.isDisabled(), 2));
    await page.waitForTimeout(1200);
    ok("it stays out", (await box.inputValue()) === "", await box.inputValue());
    ok("and the box is as low as before", (await height()) === low, [low, await height()]);
    // With words in front, only the path is taken out again.
    await page.keyboard.type("look at");
    const after = await drop();
    ok("behind words the cursor does not jump either", after.every((c) => { const [at, length] = c.split(",").map(Number); return at === length; }), after);
    const whole = await box.inputValue();
    ok("the words stay in front of it", /^look at \S*package\.json $/.test(whole), whole);
    for (let i = whole.length; i > "look at".length; i--) await page.keyboard.press("Backspace");
    await page.waitForTimeout(1200);
    ok("then only the words are left", (await box.inputValue()) === "look at", await box.inputValue());
    // Long ones make the box higher, and it comes down again.
    for (let i = 0; i < 4; i++) await drop();
    const high = await height();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    ok("a high box comes down again", high > low && (await until(async () => (await height()) === low, 2)), [low, high, await height()]);
  }),

  // Folded, a project says how many tasks it has, right in front of its button for a new one.
  test("folded-count", {}, async (t) => {
    const { page, ok } = t;
    const project = page.locator('aside [data-order="p1"]');
    await project.locator('button[title="Collapse"]').first().click();
    const count = project.locator("[data-task-count]");
    await count.waitFor();
    const gap = async () => {
      const [a, b] = [await count.boundingBox(), await project.getByRole("button", { name: /New task/i }).first().boundingBox()];
      return [Math.round(a.x), Math.round(b.x - a.x - a.width)];
    };
    const before = await gap();
    ok("the number is next to the button", before[1] >= 0 && before[1] <= 6, before);
    ok("and says what it counts", /^\d+ tasks$/.test(await count.getAttribute("title")), await count.getAttribute("title"));
    await project.hover();
    await page.waitForTimeout(300);
    ok("it stays there under the pointer", (await gap()).join() === before.join(), [before, await gap()]);
  }),

  // A long suggestion made the box several lines high when it was measured meanwhile, as in another width, and the
  // box stayed that high once the suggestion had gone.
  test("suggestion-height", { width: 1200, setup: `const line = "─".repeat(40), long = "un the tests again and then look at every page of the shop, ".repeat(5); window.__suggest = (on) => window.__demo.out("s3", "\\x1b[2J\\x1b[3J\\x1b[H⏺ Done\\r\\n" + line + "\\r\\n❯ " + (on ? "\\x1b[7mr\\x1b[27m\\x1b[2m" + long + "\\x1b[0m" : "\\x1b[7m \\x1b[27m") + "\\r\\n" + line + "\\r\\n  auto mode on\\r\\n");` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.locator(".reynr-composer textarea").filter({ visible: true }), high = () => box.evaluate((b) => b.offsetHeight), hint = () => box.getAttribute("placeholder");
    const one = await high();
    for (const how of ["comes", "stays while something is written", "stays while the window changes"]) {
      await page.evaluate(() => window.__suggest(true));
      ok(`${how}: it is suggested`, await until(async () => /look at every page/.test(await hint()), 4), await hint());
      if (/written/.test(how)) { await box.fill("x"); await page.waitForTimeout(100); await box.fill(""); await until(async () => /look at every page/.test(await hint()), 4); }
      if (/window/.test(how)) await page.setViewportSize({ width: 1000, height: 780 });
      await page.waitForTimeout(400);
      const during = await high();
      ok(`${how}: the box keeps its height`, during === one, [one, during]);
      await page.evaluate(() => window.__suggest(false));
      await until(async () => !/look at every page/.test(await hint()), 4);
      await page.waitForTimeout(300);
      ok(`${how}: and once it has gone`, (await high()) === one, [one, during, await high()]);
    }
    // Long enough for the rules to see it too.
    await page.waitForTimeout(1500);
  }),
  // The button of a suggestion takes room next to the text. Once it has gone, the text needs fewer lines.
  test("box-height", { setup: `window.__demo.metas[2].status.status = "done"; const rule = "─".repeat(60); window.__demo.screens.s3 = "\\x1b[2J\\x1b[H" + rule + "\\r\\n❯ \\x1b[7mr\\x1b[27m\\x1b[2mun the tests\\x1b[0m\\r\\n" + rule;` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const use = page.getByRole("button", { name: "Tab to use" });
    const sizes = () => box.evaluate((b) => { const now = b.offsetHeight, style = b.style.height; b.style.height = "auto"; const needs = b.scrollHeight; b.style.height = style; return [now, needs]; });
    const wrong = [];
    let seen = 0;
    for (let n = 50; n <= 110; n += 6) {
      await box.fill("");
      if (await until(() => use.isVisible(), 3)) seen++;
      await box.fill("word ".repeat(40).slice(0, n));
      await painted(page);
      const [now, needs] = await sizes();
      if (now !== needs) wrong.push([n, now, needs]);
    }
    ok("the suggestion was there each time", seen === 11, seen);
    ok("the box is as high as its text", wrong.length === 0, wrong);
    await box.fill("word ".repeat(30));
    const before = (await sizes())[0];
    await page.setViewportSize({ width: 980, height: 780 });
    ok("also after its width has changed", await until(async () => { const [now, needs] = await sizes(); return now === needs && now !== before; }, 3), [before, await sizes()]);
  }),

  // A question beside the work stands below it, where it was asked. The work goes on above.
  test("aside-order", { setup: `const T = (s) => new Date(Date.now() + s * 1000).toISOString();
    const step = { kind: "run", label: "sleep 10", detail: null, at: T(-20), ended: null, failed: false };
    window.__demo.metas[2].command = "omp"; window.__demo.metas[2].status.status = "working";
    window.__demo.talk = [{ prompt: "Wait a while", reply: "", at: T(-20), ended: T(-5), tools: 1, steps: [step], helpers: [], from: 1 }, { prompt: "? what now", reply: "I am waiting", at: T(-8), ended: T(-6), tools: 0, steps: [], helpers: [], from: 2, aside: true }];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const all = () => page.locator(".reynr-chat article").allInnerTexts();
    await page.getByText("I am waiting").waitFor();
    const [work, aside] = await all();
    ok("the work comes first and goes on", work.includes("Wait a while") && /Working/.test(work), work);
    ok("the question is below it and does not work", aside.includes("? what now") && !/Working|Ended|Went on|stopped/.test(aside), aside);
    const seen = await page.locator(".reynr-chat").evaluate((p) => { const top = p.getBoundingClientRect(); return [...p.querySelectorAll("article")].map((a) => { const r = a.getBoundingClientRect(); return r.bottom > top.top + 20 && r.top < top.bottom - 20; }); });
    ok("both are in view", seen.every(Boolean), seen);
    await page.evaluate(() => { const d = window.__demo; const now = new Date().toISOString(); d.talk = [{ ...d.talk[0], reply: "Waited long enough", ended: now, steps: d.talk[0].steps.map((s) => ({ ...s, ended: now })) }, d.talk[1]]; });
    ok("its answer comes above the question", await until(async () => (await all())[0].includes("Waited long enough")), await all());
  }),

  // A restart cut the work off. The chat must not look as if the agent had answered.
  test("restart-cut", { setup: `window.__demo.metas[2].status.status = "idle"; const T = (s) => new Date(1767000000000 + s * 1000).toISOString();
    const one = (i, more) => ({ prompt: "Question " + i, reply: "", at: T(i * 100), ended: T(i * 100 + 1), tools: 1, steps: [{ kind: "run", label: "sleep", detail: null, at: T(i * 100), ended: T(i * 100 + 1), failed: false }], helpers: [], from: i * 100, stopped: true, lost: true, ...more });
    window.__demo.talk = [one(1, { cut: true }), one(2, { reply: "Half of it" })];` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    await page.getByText("Question 2").waitFor();
    const all = await page.locator(".reynr-chat article").allInnerTexts();
    ok("an earlier one says what stopped it", all[0].includes("Interrupted by a restart") && !all[0].includes("You stopped it") && !all[0].includes("continue"), all[0]);
    ok("the last one also how to go on", all[1].includes("Half of it") && all[1].includes("Send 'continue'"), all[1]);
  }),

  // Markdown has no way to break a line in a table, so models write <br>.
  test("answer-tags", { setup: `window.__demo.talk = [{ prompt: "List", reply: "| | How |\\n|---|---|\\n| 1 | First \`/mo\`<br>Then \`Enter\`<br/>Last |\\n\\nPress <kbd>Esc</kbd>, H<sub>2</sub>O, <b>bold</b>, \`<br>\` in code, <img src=\\"https://example.com/x.png\\">\\n\\n<details>\\n<summary>More</summary>\\n\\nInside\\n\\n</details>", at: new Date(1767000000000).toISOString(), ended: new Date(1767000060000).toISOString(), tools: 0, steps: [], helpers: [], from: 0 }];` }, async (t) => {
    await t.row("s3").click();
    await t.button("Chat").click();
    const prose = t.page.locator(".reynr-prose").filter({ visible: true }).first();
    const cell = prose.locator("td").nth(1);
    await cell.waitFor();
    const text = await prose.innerText();
    t.ok("a table cell has three lines", (await cell.innerText()).split("\n").length === 3 && (await cell.locator("br").count()) === 2, await cell.innerText());
    t.ok("simple tags are drawn", (await prose.locator("kbd").count()) === 1 && (await prose.locator("sub").count()) === 1 && !/<\/?(kbd|sub|b|details|summary)>/.test(text), text);
    t.ok("code keeps its tag", (await prose.locator("p code").first().innerText()) === "<br>");
    t.ok("a picture stays as text", text.includes('<img src="https://example.com/x.png">') && (await prose.locator("img").count()) === 0, text);
    await t.look("answer-tags");
  }),

  // The browser leaves out what it only draws: bold, code, numbers and marks of lists, addresses of links.
  test("copy", { setup: `window.__demo.talk = [{ prompt: "List", reply: ${JSON.stringify("## A title with `code`\n\nIntro **bold** and *slanted* and ~~gone~~ text, `code` too.\n\n3. first `code`\n4. **second**\n   - inner\n   - other\n5. third\n\n- dot\n- [x] done\n- [ ] open\n\n| a | b |\n| --- | ---: |\n| 1 | **2**<br>3 |\n\n> quoted **bold**\n\n> [!NOTE]\n> Take care\n\n```js\nconst a = 1;\n  b(\"**\");\n```\n\n```\nplain\n```\n\nSee [the site](https://reynr.dev) or https://example.com and [a file](docs/a.md) and ![a picture](https://example.com/x.png).\n\n---\n\nEnd")}, at: "2026-09-23T10:00:00Z", steps: [], more_steps: 0 }];` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    const prose = page.locator(".reynr-prose").filter({ visible: true }).first();
    await prose.locator("pre").first().waitFor();
    await page.waitForTimeout(300);
    const copied = (pick) => page.evaluate((how) => {
      const box = [...document.querySelectorAll(".reynr-prose")].find((e) => e.clientHeight);
      const items = [...box.querySelectorAll("ol > li")];
      const letters = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); const all = []; while (w.nextNode()) all.push(w.currentNode); return all; };
      const range = document.createRange();
      if (how === "all") range.selectNodeContents(box);
      if (how === "items") { range.setStart(letters(items[0])[0], 0); range.setEnd(letters(items[1])[0], 6); }
      if (how === "middle") { range.setStart(letters(items[0])[0], 2); range.setEnd(letters(items[2])[0], 5); }
      if (how === "one") { range.setStart(letters(items[1])[0], 0); range.setEnd(letters(items[1])[0], 6); }
      const s = getSelection(); s.removeAllRanges(); s.addRange(range);
      const data = new DataTransfer();
      const event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true });
      box.dispatchEvent(event);
      return { text: data.getData("text/plain") || s.toString(), html: data.getData("text/html") };
    }, pick);
    const all = await copied("all");
    const source = await page.evaluate(() => window.__demo.talk[0].reply);
    ok("everything as the agent wrote it", all.text === source, all.text);
    const items = await copied("items");
    ok("a part of a list", items.text === "3. first `code`\n4. **second**", items.text);
    ok("formatted text keeps the list", /^<ol start="3"><li>/.test(items.html), items.html);
    ok("from the middle of an item", (await copied("middle")).text === "rst `code`\n4. **second**\n   - inner\n   - other\n5. third", (await copied("middle")).text);
    ok("inside one item", (await copied("one")).text === "second", (await copied("one")).text);
    // Dragged and copied the way a user does it.
    await page.locator(".reynr-chat").filter({ visible: true }).hover();
    await page.mouse.wheel(0, -9999);
    await page.waitForTimeout(400);
    const first = await prose.locator("ol > li").first().boundingBox();
    const last = await prose.locator("ol > li").last().boundingBox();
    await page.evaluate(() => { getSelection().removeAllRanges(); window.addEventListener("copy", (e) => (window.__copied = e.clipboardData?.getData("text/plain")), { once: true }); });
    await page.mouse.move(first.x + 1, first.y + 8);
    await page.mouse.down();
    await page.mouse.move(last.x + 20, last.y + 10, { steps: 6 });
    await page.mouse.move(last.x + last.width - 2, last.y + 10, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.press("ControlOrMeta+c");
    await until(async () => page.evaluate(() => window.__copied));
    ok("dragged with the mouse", (await page.evaluate(() => window.__copied)) === "3. first `code`\n4. **second**\n   - inner\n   - other\n5. third", await page.evaluate(() => window.__copied ?? null));
  }),

  // Pressing a line again and again selects it up to the start of what comes next, outside of the code.
  test("copy-line", { height: 900, setup: `window.__demo.talk = [{ prompt: "How?", reply: ${JSON.stringify("Run this:\n\n```sh\ncd shop\nnpm install\nnpm run remove --yes\n```\n\nThen this one:\n\n```sh\nnpm test\n```\n\nDone. See `a.ts` for more.\n\n```sh\nls the-end\n```")}, at: "2026-09-23T10:10:00Z", from: 0, steps: [], more_steps: 0, helpers: [] }];` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    if (!(await page.locator(".reynr-chat").isVisible().catch(() => false))) await t.button("Chat").click();
    // Its colors come a moment later, in place of the plain words.
    await page.locator(".reynr-prose pre code span").first().waitFor();
    await page.evaluate(() => window.addEventListener("copy", (e) => (window.__copied = e.clipboardData?.getData("text/plain"))));
    for (const [line, times] of [["cd shop", 3], ["npm install", 3], ["npm run remove --yes", 3], ["npm test", 3], ["ls the-end", 3], ["Done. See", 3]]) {
      const at = await page.evaluate((words) => {
        const walk = document.createTreeWalker(document.querySelector(".reynr-chat"), NodeFilter.SHOW_TEXT);
        const all = [...document.querySelectorAll(".reynr-prose pre code, .reynr-prose p")].find((e) => e.textContent.includes(words));
        let seen = 0;
        const from = all.textContent.indexOf(words) + 1;
        walk.currentNode = all;
        while (walk.nextNode()) {
          const n = walk.currentNode;
          if (from < seen + n.length) {
            const r = document.createRange();
            r.setStart(n, from - seen);
            r.setEnd(n, from - seen + 1);
            r.startContainer.parentElement.scrollIntoView({ block: "center" });
            const b = r.getBoundingClientRect();
            return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
          }
          seen += n.length;
        }
      }, line);
      await page.evaluate(() => (window.__copied = undefined));
      await page.mouse.click(at.x, at.y, { clickCount: times });
      await page.keyboard.press("ControlOrMeta+c");
      await until(() => page.evaluate(() => window.__copied !== undefined), 2);
      const got = await page.evaluate(() => window.__copied);
      if (line !== "Done. See") {
        const drawn = await page.evaluate(() => {
          const range = getSelection().getRangeAt(0);
          const box = range.getBoundingClientRect();
          const code = document.querySelector(".reynr-prose pre code").getBoundingClientRect();
          return { text: getSelection().toString(), wide: box.width / code.width, high: box.height };
        });
        ok(`only its letters are marked: "${line}"`, drawn.text === line && drawn.wide < 0.6 && drawn.high < 26, drawn);
      }
      if (line === "npm run remove --yes") await t.look("copy-line");
      ok(`only the line "${line}"`, got === (line === "Done. See" ? "Done. See `a.ts` for more." : line), got);
    }
  }),
  // The copy button gives the source. Dragging over the whole answer must give the very same text.
  test("copy-same", { setup: `window.__demo.talk = ${JSON.stringify(WRITTEN.map((reply, i) => ({ prompt: `Q${i}`, reply, at: `2026-09-23T10:${10 + i}:00Z`, from: i * 10, steps: [], more_steps: 0 })))}; const write = (text) => (window.__clip = text, Promise.resolve()); Object.defineProperty(navigator, "clipboard", { value: { writeText: write, readText: async () => window.__clip } });` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    await page.locator(".reynr-prose").filter({ visible: true }).first().waitFor();
    await page.waitForTimeout(500);
    // After the app's own listener.
    await page.evaluate(() => window.addEventListener("copy", (e) => (window.__dragged = e.clipboardData?.getData("text/plain"))));
    for (let i = 0; i < WRITTEN.length; i++) {
      const answer = page.locator(".reynr-chat article").filter({ visible: true }).nth(i);
      await answer.getByRole("button", { name: "Copy answer" }).click();
      const byButton = await page.evaluate(() => window.__clip);
      const ends = await answer.locator(".reynr-prose").evaluate((prose) => {
        const box = prose.closest(".reynr-chat");
        box.scrollTop += prose.getBoundingClientRect().top - box.getBoundingClientRect().top - 60;
        const walk = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest("button, figcaption") || !n.nodeValue.trim() ? 2 : 1));
        const all = [];
        while (walk.nextNode()) all.push(walk.currentNode);
        const at = (n, k) => { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); const b = r.getBoundingClientRect(); return [b.left, b.right, (b.top + b.bottom) / 2]; };
        const first = all[0], last = all.at(-1);
        const [l, , y1] = at(first, first.nodeValue.search(/\S/)), [, r, y2] = at(last, last.nodeValue.trimEnd().length - 1);
        getSelection().removeAllRanges();
        window.__dragged = null;
        return { from: [l + 0.5, y1], to: [r + 1, y2] };
      });
      await page.waitForTimeout(80);
      await page.mouse.move(...ends.from);
      await page.mouse.down();
      await page.mouse.move((ends.from[0] + ends.to[0]) / 2, (ends.from[1] + ends.to[1]) / 2, { steps: 4 });
      await page.mouse.move(...ends.to, { steps: 4 });
      await page.mouse.up();
      await page.keyboard.press("ControlOrMeta+c");
      await until(async () => page.evaluate(() => window.__dragged !== null), 2);
      const byDrag = await page.evaluate(() => window.__dragged);
      ok(`answer ${i}: dragged and by button`, byButton === WRITTEN[i] && byDrag === byButton, { byButton, byDrag });
      // Any blocks of it are a piece of the source too.
      const pieces = await answer.locator(".reynr-prose").evaluate((prose) => {
        const out = [];
        for (let a = 0; a < prose.children.length; a++) for (let b = a; b < prose.children.length; b++) {
          const range = document.createRange();
          range.setStartBefore(prose.children[a]);
          range.setEndAfter(prose.children[b]);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          const e = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
          prose.dispatchEvent(e);
          out.push(e.clipboardData.getData("text/plain"));
        }
        return out;
      });
      ok(`answer ${i}: parts of it`, pieces.every((x) => x && WRITTEN[i].includes(x)), pieces.filter((x) => !x || !WRITTEN[i].includes(x)));
    }
  }),

  // A password is not shown, so nobody sees that the keyboard is set to Korean.
  test("password", { setup: `window.__demo.screens.s3 = "$ sudo true\\r\\nPassword:";` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    const note = page.getByRole("status").filter({ hasText: "Korean letters" });
    const input = page.locator(".xterm-helper-textarea").filter({ visible: true }).first();
    await page.locator(".xterm-screen").filter({ visible: true }).first().click();
    await page.waitForTimeout(500);
    const sizes = (await t.calls("resize_session")).length;
    await page.keyboard.type("abc");
    await page.waitForTimeout(300);
    ok("quiet for Latin letters", (await note.count()) === 0);
    await input.pressSequentially("ㅁ");
    ok("tells about Korean ones", await until(async () => (await note.count()) === 1));
    ok("the terminal keeps its size", (await t.calls("resize_session")).length === sizes);
    ok("changes nothing that is typed", (await t.calls("write_session")).map((c) => c.data).join("").endsWith("abcㅁ"), await t.calls("write_session"));
    await t.look("password");
    await page.keyboard.press("Control+u");
    ok("goes when it is cleared", await until(async () => (await note.count()) === 0));
    await page.evaluate(() => window.__demo.out("s3", "\r\n$ "));
    await input.pressSequentially("ㅁ");
    await page.waitForTimeout(400);
    ok("only for passwords", (await note.count()) === 0);
  }),

  // An answer pinned long ago is read again from the file, and gone back to, after a restart.
  test("pin", { setup: `window.__demo.tail = 4; window.__demo.metas[2].command = "claude"; window.__demo.metas[2].status.status = "done"; window.__demo.talk = Array.from({ length: 16 }, (_, i) => ({ prompt: "Question " + i, reply: "## Answer " + i + "\\n\\n" + "Some words about it.\\n\\n".repeat(8), at: new Date(1767000000000 + i * 6e5).toISOString(), ended: new Date(1767000060000 + i * 6e5).toISOString(), from: i * 100, tools: 0, steps: [], helpers: [] }));` }, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    await page.locator(".reynr-prose").first().waitFor();
    const line = page.locator("[data-chat] button[aria-expanded]").filter({ has: page.getByText("Pinned answer") });
    const top = (n) => page.evaluate((x) => { const a = document.querySelector(`article[data-from="${x}"] .reynr-prose`); return a ? Math.round(a.getBoundingClientRect().top - document.querySelector(".reynr-chat").getBoundingClientRect().top) : null; }, n);
    const pinTurn = async (n) => { const a = page.locator(`article[data-from="${n}"]`); await a.hover(); await a.getByRole("button", { name: "Pin to the top" }).click(); };
    const more = page.getByRole("button", { name: "Show earlier messages" });
    while (!(await page.locator('article[data-from="300"]').count())) { await more.click(); await page.waitForTimeout(150); }
    const drawn = (n) => page.locator(`article[data-from="${n}"]`).getByRole("button", { name: "Pin to the top" }).locator("svg").evaluate((e) => getComputedStyle(e).fill + getComputedStyle(e).color);
    const empty = await drawn(300);
    await pinTurn(300);
    ok("the pressed pin looks different", empty.startsWith("none") && !(await drawn(300)).startsWith("none"), [empty, await drawn(300)]);
    ok("shows its title", (await line.innerText()).trim().endsWith("Answer 3"), await line.innerText());
    await pinTurn(1200);
    ok("another one takes its place", (await line.count()) === 1 && (await line.innerText()).trim().endsWith("Answer 12"));
    await pinTurn(300);
    ok("saves no words", await page.evaluate(() => { const s = localStorage.getItem("reynr.pinnedAnswers.v1"); return s.includes("300") && !s.includes("Answer"); }));
    await page.reload();
    await t.row("s3").click();
    if (!(await page.locator(".reynr-chat").isVisible().catch(() => false))) await t.button("Chat").click();
    ok("is there after a restart", await until(async () => (await line.count()) === 1 && (await line.innerText()).trim().endsWith("Answer 3")));
    ok("without loading the pages between", (await page.locator('article[data-from="300"]').count()) === 0);
    await line.click();
    const before = (await t.calls("write_session")).length;
    await page.getByRole("textbox", { name: EN.box }).filter({ visible: true }).focus();
    await page.keyboard.press("Escape");
    ok("Esc folds it and does not stop the agent", (await line.getAttribute("aria-expanded")) === "false" && (await t.calls("write_session")).length === before);
    await line.click();
    await page.getByRole("button", { name: "Show in the chat" }).click();
    ok("goes to it in the conversation", await until(async () => { const y = await top(300); return y !== null && Math.abs(y) < 40; }), await top(300));
    await page.waitForTimeout(1200);
    ok("and stays there", Math.abs((await top(300)) ?? 999) < 40, await top(300));
    await page.getByRole("button", { name: "Unpin", exact: true }).first().click();
    ok("can be unpinned", (await line.count()) === 0);
  }),

  // The daemon counts keys. The box on the screen tells whether something is really left there.
  test("empty-box", { setup: `const line = "─".repeat(60); window.__box = (t) => "\\x1b[2J\\x1b[H\\r\\n" + line + "\\r\\n❯ " + t + "\\r\\n" + line + "\\r\\n  auto mode on\\r\\n"; window.__demo.screens.s3 = window.__box("\\x1b[7mR\\x1b[0;2mun the tests\\x1b[0m");` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN);
    const box = page.getByRole("textbox", { name: EN.box }).filter({ visible: true });
    const send = async (text) => { await box.fill(text); await box.press("Enter"); await page.waitForTimeout(400); return (await t.calls("prompt_session")).at(-1)?.afterDraft; };
    await page.waitForTimeout(400);
    ok("a suggestion is no text of the user", (await send("one")) === true);
    await page.evaluate(() => window.__demo.out("s3", window.__box("half a sentence")));
    await page.waitForTimeout(300);
    ok("their own text is", (await send("two")) === false);
  }),

  // A new question comes into view. Once its steps reach the bottom they are followed, except while
  // the reader is further up.
  test("chat-follow", { setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__grow = (n, reply = "") => { window.__demo.talk = [{ prompt: "Before", reply: Array(60).fill("Text").join("\\n\\n"), at: new Date(1767000000000).toISOString(), ended: at, from: 0, tools: 0, steps: [], helpers: [] }, ...(n < 0 ? [] : [{ prompt: "Sort them", reply, at, ended: reply ? at : null, from: 1, tools: n, steps: Array.from({ length: n }, (_, i) => ({ kind: "other", label: "Tool", detail: "step " + (i + 1), failed: false, at, ended: null })), helpers: [] }])]; }; __grow(-1);` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    const at = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); const q = [...b.querySelectorAll("article")].pop(); return { left: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight), top: Math.round(b.scrollTop), question: Math.round(q.getBoundingClientRect().top - b.getBoundingClientRect().top), n: b.querySelectorAll("article").length, high: b.scrollHeight }; });
    const grow = async (n, reply) => { const before = (await at()).high; await page.evaluate(([k, r]) => window.__grow(k, r), [n, reply]); await until(async () => (await at()).high !== before, 6); await page.waitForTimeout(250); return at(); };
    await page.waitForTimeout(500);
    const first = await grow(2);
    ok("the question comes into view", first.n === 2 && first.left < 3 && first.question >= 0, first);
    let many = await grow(40);
    // Looked at between the last steps and the next picture of the page. Nothing else comes in now, so
    // a page that had stopped following would stay where it is.
    if (many.left >= 3) await until(async () => (await at()).left < 3, 4), (many = { first: many, ...(await at()) });
    ok("the steps are followed", many.left < 3 && many.question < -100, many);
    await page.locator(".reynr-chat").hover();
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(400);
    const up = await at();
    const stays = await grow(50);
    ok("not while the reader is further up", Math.abs(stays.top - up.top) < 3 && stays.left > 200, { up, stays });
    await page.mouse.wheel(0, 9000);
    await page.waitForTimeout(400);
    const again = await grow(60);
    ok("again once they are back at the end", again.left < 3, again);
    await page.evaluate(() => window.__demo.status("s3", "blocked"));
    await page.waitForTimeout(400);
    const asks = await grow(62);
    ok("a question leaves a long turn at its end", asks.left < 3, asks);
    // The web view is not told when the mouse is let go outside the window.
    await page.evaluate(() => document.querySelector(".reynr-chat article").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    await page.evaluate(() => window.__demo.status("s3", "working"));
    await page.waitForTimeout(400);
    const lost = await grow(63);
    ok("nor does a lost mouse button stop it from being followed", lost.left < 3, lost);
    // Moving it again tells that no button is down.
    await page.mouse.move(700, 300);
    await page.evaluate(() => window.__demo.status("s3", "blocked"));
    await page.waitForTimeout(400);
    const short = await grow(3);
    ok("what was asked stays in view beside a question", short.question >= -3, short);
    await page.evaluate(() => window.__demo.status("s3", "working"));
    await page.waitForTimeout(400);
    let goesOn = await grow(64);
    // As above: nothing else comes in, so a page that had stopped following would stay where it is.
    if (goesOn.left >= 3) await until(async () => (await at()).left < 3, 4), (goesOn = { first: goesOn, ...(await at()) });
    ok("and the steps are followed after it", goesOn.left < 3, goesOn);
    await page.evaluate(() => window.__demo.status("s3", "done"));
    const end = await grow(64, Array(50).fill("Done").join("\n\n"));
    ok("to the end of the answer", end.left < 3, end);
    // Agents in the background go on after it. The last words are waited for 6 seconds.
    await page.waitForTimeout(6500);
    const later = await grow(70, Array(60).fill("Done").join("\n\n"));
    ok("also when more comes after it is done", later.left < 3, later);
    // The reader opens something: what they pressed stays where it is.
    const steps = page.locator(".reynr-chat article").last().locator("button[aria-expanded]").first();
    await steps.evaluate((b) => b.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(700);
    const y = () => steps.evaluate((b) => Math.round(b.getBoundingClientRect().top));
    const before = await y();
    // Also on a computer that is so busy that they open late.
    await page.evaluate(() => window.addEventListener("click", () => { for (const from = Date.now(); Date.now() - from < 700; ); }, { capture: true, once: true }));
    await steps.click();
    await page.waitForTimeout(500);
    ok("opening the steps keeps the place", Math.abs((await y()) - before) < 3, [before, await y()]);
  }),

  // More comes in between the scroll to the end and the moment the page is told about it.
  test("chat-follow-meanwhile", { setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__grow = (n, reply = "") => { window.__demo.talk = [{ prompt: "Before", reply: Array(60).fill("Text").join("\\n\\n"), at: new Date(1767000000000).toISOString(), ended: at, from: 0, tools: 0, steps: [], helpers: [] }, ...(n < 0 ? [] : [{ prompt: "Sort them", reply, at, ended: reply ? at : null, from: 1, tools: n, steps: Array.from({ length: n }, (_, i) => ({ kind: "other", label: "Tool", detail: "step " + (i + 1), failed: false, at, ended: null })), helpers: [] }])]; }; __grow(-1);` }, async (t) => {
    const { page, ok } = t;
    await chat(t, EN, "working");
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__grow(50));
    const left = () => page.evaluate(() => { const b = document.querySelector(".reynr-chat"); return Math.round(b.scrollHeight - b.scrollTop - b.clientHeight); });
    ok("the steps are followed", await until(async () => (await page.locator(".reynr-chat article").count()) === 2, 5) && await page.waitForTimeout(400).then(left) < 3, await left());
    await page.locator(".reynr-chat").hover();
    await page.mouse.wheel(0, -300);
    ok("not once the reader is further up", await until(async () => (await left()) > 200, 3), await left());
    await page.waitForTimeout(700);
    const add = (toEnd) => page.evaluate((end) => new Promise((done) => {
      const b = document.querySelector(".reynr-chat"), e = document.createElement("div");
      e.style.height = "290px";
      b.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 200 }));
      b.scrollTop = end ? b.scrollHeight : b.scrollTop + 20;
      b.firstElementChild.append(e);
      setTimeout(() => done(Math.round(b.scrollHeight - b.scrollTop - b.clientHeight)), 400);
    }), toEnd);
    const part = await add(false);
    ok("a little further down is not the end", part > 400, part);
    const end = await add(true);
    ok("at the end it is followed again, also when more came at that moment", end < 3, end);
    const before = await page.evaluate(() => document.querySelector(".reynr-chat").scrollHeight);
    await page.evaluate(() => window.__grow(70));
    ok("and stays so", await until(async () => (await page.evaluate(() => document.querySelector(".reynr-chat").scrollHeight)) > before && (await left()) < 3, 5), await left());
    // Steps make room for the answer: the page is shorter for a moment, and the web view moves it up.
    const swap = (turned) => page.evaluate((deltaY) => new Promise((done) => {
      const b = document.querySelector(".reynr-chat"), long = document.createElement("div"), more = document.createElement("div");
      long.style.height = "120px", more.style.height = "260px";
      b.firstElementChild.append(long);
      setTimeout(() => {
        const start = Math.round(b.scrollHeight - b.scrollTop - b.clientHeight);
        b.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY }));
        if (deltaY < 0) b.scrollTop -= 90;
        long.remove();
        void b.scrollTop;
        b.firstElementChild.append(more);
        setTimeout(() => done([start, Math.round(b.scrollHeight - b.scrollTop - b.clientHeight)]), 700);
      }, 700);
    }), turned);
    const down = await swap(200);
    ok("a page that was shorter for a moment is not the reader going up", down[0] < 3 && down[1] < 3, down);
    const up = await swap(-200);
    ok("but the reader can still go up at that moment", up[0] < 3 && up[1] > 200, up);
    await page.evaluate(() => { const b = document.querySelector(".reynr-chat"); b.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 9000 })); b.scrollTop = b.scrollHeight; });
    await page.waitForTimeout(700);
    // The same when the page stood still after the wheel, and while a button of the mouse is down.
    const later = (does) => page.evaluate((does) => new Promise((done) => {
      const b = document.querySelector(".reynr-chat"), long = document.createElement("div"), more = document.createElement("div");
      long.style.height = "120px", more.style.height = "260px";
      b.firstElementChild.append(long);
      setTimeout(() => {
        const start = Math.round(b.scrollHeight - b.scrollTop - b.clientHeight);
        if (does === "wheel") b.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 200 }));
        else b.querySelector("article").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        for (const from = Date.now(); Date.now() - from < 600; );
        requestAnimationFrame(() => {
          long.remove();
          void b.scrollTop;
          b.firstElementChild.append(more);
          setTimeout(() => {
            window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
            done([start, Math.round(b.scrollHeight - b.scrollTop - b.clientHeight)]);
          }, 700);
        });
      }, 700);
    }), does);
    const slow = await later("wheel");
    ok("nor when the page stood still for a moment", slow[0] < 3 && slow[1] < 3, slow);
    const pressed = await later("press");
    ok("nor while the mouse is only pressed", pressed[0] < 3 && pressed[1] < 3, pressed);
  }),

  // An agent's helpers are listed under the box to write in, as wide as it, also with open panes.
  test("chat-helpers", { settings: { showActivity: true }, setup: `window.__demo.metas[2].status.status = "working"; const at = new Date().toISOString(); window.__demo.talk = [{ prompt: "Where is it?", reply: "", at, ended: null, from: 0, tools: 1, steps: [{ kind: "agent", label: "Agent", detail: "Read the help page", failed: false, at, ended: null }], helpers: [{ id: "h1", name: "Read the help page", role: "", model: "", prompt: "", reply: "", at, ended: null, done: false, tools: 2, steps: [{ kind: "web", label: "WebFetch", detail: "example.com/docs", failed: false, at, ended: null }] }] }];` }, async (t) => {
    const { page, ok } = t;
    await page.setViewportSize({ width: 1900, height: 780 });
    await chat(t, EN, "working");
    const line = page.getByText("1 agent working").filter({ visible: true });
    await line.waitFor();
    await page.locator(".reynr-composer").filter({ visible: true }).waitFor();
    const ends = () => page.evaluate(() => {
      const [box, row] = [".reynr-composer", ".reynr-activity > div"].map((q) => [...document.querySelectorAll(q)].find((e) => e.offsetParent)?.getBoundingClientRect());
      return box && row && [row.left - box.left, row.right - box.right].map(Math.round);
    });
    ok("as wide as the box", String(await ends()) === "0,0", await ends());
    await page.locator(".reynr-activity button").filter({ visible: true }).first().click();
    const list = await page.locator(".reynr-popover").boundingBox();
    const box = await page.locator(".reynr-composer").filter({ visible: true }).boundingBox();
    ok("so are its steps", Math.abs(list.x - box.x) < 2 && Math.abs(list.width - box.width) < 3, { list, box });
    await page.keyboard.press("Escape");
  }),

  test("dialog-select", {}, async (t) => {
    const { page, ok } = t;
    const dialog = page.getByRole("dialog");
    await t.button("Settings").click();
    const title = await dialog.getByRole("heading").first().boundingBox();
    // Selecting text often ends outside the dialog.
    const select = async (box) => {
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(6, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(200);
    };
    await select(title);
    ok("settings stay open", (await dialog.count()) === 1);
    if ((await dialog.count()) === 0) await t.button("Settings").click();
    await t.button("General").click();
    await t.button("Show").click();
    const text = page.getByRole("textbox", { name: "What to send" });
    await page.waitForTimeout(300);
    await select(await text.boundingBox());
    ok("the report stays open", (await text.count()) === 1);
    if ((await text.count()) === 0) return;
    await page.mouse.click(6, 300);
    ok("a click outside still closes it", await until(async () => (await text.count()) === 0));
  }),

  // Branches and commits from the graph: the line above it, the menu of a commit, what is asked first, and a conflict.
  // Everything with branches, from the name of the branch at the top.
  // A remote branch that is here already leads to the one here, and new ones are found by opening the menu.
  test("branch-menu-remote", { setup: `const id = (x) => x.repeat(40), sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 };
      __demo.graph = () => ({ more: false, doing: null, sync, commits: [], folders: [], running: [] });
      window.__remote = ["origin/main", "origin/fix", "origin/busy"];
      __demo.look = () => new Promise((yes, no) => { window.__looked = (fails) => (fails ? no("fatal: unable to access") : yes(null)); });
      __demo.branches = () => ({ root: __demo.P, head: id("b"), doing: null, sync,
        folders: [{ root: __demo.P, head: id("b"), branch: "main" }, { root: "/w/busy", head: id("c"), branch: "busy" }],
        branches: [...["main", "fix", "busy"].map((name) => ({ name, kind: "branch", id: id("b"), mine: true })), ...window.__remote.map((name) => ({ name, kind: "remote", id: id("e"), mine: false }))] });` }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    const top = page.locator("[data-branch-button]"), menu = page.getByRole("menu", { name: "Branches and Git actions" }), side = page.locator("[data-branch-side]");
    const row = (n) => menu.locator(`[data-branch="${n}"]`), looking = page.locator("[data-branch-look]");
    await top.click();
    await row("origin/fix").waitFor();
    ok("the branches do not wait for the remote", /Looking for new branches/.test(await looking.innerText()));

    // Pointing at a branch is enough.
    await row("origin/fix").hover();
    ok("pointing opens the menu at the side", await until(() => side.isVisible(), 3));
    ok("without taking the cursor from the search", await menu.locator("input").evaluate((e) => e === document.activeElement));
    ok("it leads to the local one", await side.getByRole("menuitem", { name: "Switch to local fix" }).isVisible(), await side.innerText());
    await t.look("side");
    await row("origin/busy").hover();
    ok("it follows the pointer, and says why it can't switch", await until(async () => /busy is in use in another workspace/.test(await side.innerText()), 3), await side.innerText());
    await row("origin/main").hover();
    ok("also for the one in use", await until(async () => /You are on main now/.test(await side.innerText()), 3), await side.innerText());
    await menu.getByRole("menuitem", { name: /^New branch/ }).hover();
    ok("it closes over something else", await until(async () => !(await side.isVisible()), 3));

    await page.evaluate(() => { window.__remote.push("origin/new"); window.__looked(); });
    ok("a new one appears", await until(() => row("origin/new").isVisible(), 3));
    ok("and the line goes", (await looking.count()) === 0);
    await row("origin/new").hover();
    await until(() => side.isVisible(), 3);
    ok("it can be switched to", await side.getByRole("menuitem", { name: "Switch to it" }).isVisible(), await side.innerText());
    await row("origin/fix").hover();
    await side.getByRole("menuitem", { name: "Switch to local fix" }).click();
    const acts = async () => (await t.calls("git_act")).map((c) => c.action);
    ok("goes to the local branch", await until(async () => { const a = (await acts()).at(-1); return a?.kind === "switch" && a.name === "fix" && a.remote === false; }, 3), await acts());
    await top.click();
    await row("main").waitFor();
    ok("the remote is not asked again at once", (await t.calls("git_look")).length === 1);
  }),
  // The rows did nothing for a quarter of a second, and nothing at all while the pointer moved on.
  test("branch-menu-quick", { setup: `const id = (x) => x.repeat(40), sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 };
      __demo.look = () => Promise.resolve(null);
      __demo.branches = () => ({ root: __demo.P, head: id("b"), doing: null, sync, folders: [{ root: __demo.P, head: id("b"), branch: "main" }],
        branches: ["branch", "remote"].flatMap((kind) => Array.from({ length: 200 }, (_, i) => ({ name: (kind === "remote" ? "origin/" : "") + (i ? "feature/" + i : "main"), kind, id: id("b"), mine: false }))) });` }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await page.locator("[data-branch-button]").click();
    const menu = page.getByRole("menu", { name: "Branches and Git actions" }), side = page.locator("[data-branch-side]");
    await menu.locator('[data-branch="feature/8"]').waitFor();
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      window.__took = [];
      document.addEventListener("pointermove", (e) => {
        const row = e.target.closest?.("[data-branch]");
        // Counted in frames, which a busy computer draws later but not more of.
        let frames = 0;
        if (!row || row === window.__row) return;
        window.__row = row;
        const look = () => (document.querySelector("[data-branch-side]")?.getAttribute("aria-label") === row.dataset.branch ? window.__took.push(frames) : ++frames < 60 && requestAnimationFrame(look));
        requestAnimationFrame(look);
      }, true);
    });
    const at = async (n) => { const b = await menu.locator(`[data-branch="${n}"]`).boundingBox(); return [b.x + 60, b.y + b.height / 2]; };
    for (const n of [1, 2, 3, 4, 5, 6]) await page.mouse.move(...(await at(`feature/${n}`)));
    await page.waitForTimeout(300);
    const took = await page.evaluate(() => window.__took);
    ok("each branch opens at once, also while the pointer goes on", took.length === 6 && Math.max(...took) <= 2, took);
    const lit = await menu.locator('[data-branch="feature/6"]').evaluate((e) => getComputedStyle(e).backgroundColor);
    ok("the row is marked", lit !== "rgba(0, 0, 0, 0)", lit);
    // To the last entry at the side, over the branches below.
    const from = await at("feature/6"), to = await side.getByRole("menuitem").last().boundingBox();
    // On a busy computer the pointer can stand still on the way, which does choose the branch below it. Then it goes again.
    for (let n = 0; n < 5; n++) {
      await page.evaluate(() => { let was = performance.now(); window.__stood = 0; window.__way?.abort(); window.__way = new AbortController(); document.addEventListener("pointermove", () => { const now = performance.now(); window.__stood = Math.max(window.__stood, now - was); was = now; }, { capture: true, signal: window.__way.signal }); });
      await page.mouse.move(to.x + 30, to.y + 10, { steps: 12 });
      if ((await page.evaluate(() => window.__stood)) < 100) break;
      await page.mouse.move(...(await at("feature/5")));
      await page.mouse.move(...from);
      await until(async () => (await side.getAttribute("aria-label")) === "feature/6", 3);
    }
    ok("the way to the side does not change it", (await side.getAttribute("aria-label")) === "feature/6", [from, await side.getAttribute("aria-label")]);
  }),
  test("branch-menu-offline", { setup: `const sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 };
      __demo.look = () => Promise.reject("fatal: unable to access");
      __demo.branches = () => ({ root: __demo.P, head: "b".repeat(40), doing: null, sync, folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }], branches: [{ name: "main", kind: "branch", id: "b".repeat(40), mine: true }] });` }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await page.locator("[data-branch-button]").click();
    ok("says that the remote could not be asked", await until(async () => /could not be reached/.test(await page.locator("[data-branch-look]").innerText()), 3));
    ok("and the branches stay", await page.locator('[data-branch="main"]').isVisible());
  }),
  // Something fails while the menu is open again: what it says must not take the branches away.
  test("branch-menu-fails", { setup: `const id = (x) => x.repeat(40), sync = { remote: true, upstream: "origin/main", ahead: 1, behind: 0 };
      __demo.graph = () => ({ more: false, doing: null, sync, commits: [], folders: [], running: [] });
      __demo.gitAct = () => new Promise((_, no) => { window.__fail = () => no("fatal: no such remote"); });
      __demo.branches = () => ({ root: __demo.P, head: id("b"), folders: [{ root: __demo.P, head: id("b"), branch: "main" }], doing: null, sync, branches: [{ name: "main", kind: "branch", id: id("b"), mine: true }] });` }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    const top = page.locator("[data-branch-button]"), menu = page.getByRole("menu", { name: "Branches and Git actions" });
    await top.click(), await menu.getByRole("menuitem", { name: /^Push/ }).click();
    await until(() => page.evaluate(() => Boolean(window.__fail)), 3);
    await top.click(), await menu.locator('[data-branch="main"]').waitFor();
    await page.evaluate(() => window.__fail());
    ok("it says what went wrong", await until(async () => /no such remote/.test(await menu.getByRole("alert").innerText()), 3));
    ok("and the branches stay", (await menu.locator('[data-branch="main"]').count()) === 1, await menu.innerText());
    await page.keyboard.press("Escape");
    ok("it still says so once the menu is closed", await until(async () => /no such remote/.test(await page.locator("[data-branch-result]").innerText()), 3));
  }),
  ...[["en", 1280], ["ko", 1280], ["en", 760]].map(([lang, width]) => test(`branch-menu-${lang}-${width}`, { lang, width,
    setup: `const s = Math.floor(Date.now()/1000), c = (id, ago, parents, title, refs = []) => ({ id: id.repeat(40), parents: parents.map((p) => p.repeat(40)), time: s - ago*60, title, author: "Minsu", mine: true, refs, turns: [] });
      window.__git = { doing: null, sync: { remote: true, upstream: "origin/main", ahead: 2, behind: 1 } };
      __demo.graph = () => ({ more: false, ...window.__git,
        commits: [c("a", 8, ["d"], "Show the price with tax", [{ name: "feature/pay", kind: "branch" }]), c("b", 10, ["d"], "Add the sign-in screen", [{ name: "main", kind: "branch" }]), c("e", 20, ["d"], "Their fix", [{ name: "origin/fix", kind: "remote" }]), c("d", 50, [], "Set up the project")],
        folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }], running: [] });
      __demo.gitPreview = (a) => window.__seen ?? { commits: ["Show the price with tax"], count: 1, files: 2, conflicts: [], pushed: false, dirty: false };
      __demo.gitAct = (a) => { if (a.kind === "merge" && window.__clash) window.__git.doing = window.__clash; else if (a.kind === "abort" || a.kind === "continue") window.__git.doing = null; return { doing: window.__git.doing, undo: window.__git.doing || a.kind === "abort" ? null : { of: a.kind } }; };
      const id = (x) => x.repeat(40);
      __demo.branches = () => ({ root: __demo.P, head: id("b"), folders: [{ root: __demo.P, head: id("b"), branch: "main" }], ...window.__git, branches: [
        { name: "feature/pay", kind: "branch", id: id("a"), mine: false }, { name: "main", kind: "branch", id: id("b"), mine: true }, { name: "done", kind: "branch", id: id("d"), mine: true },
        { name: "origin/main", kind: "remote", id: id("e"), mine: false }, { name: "origin/fix", kind: "remote", id: id("f"), mine: false }] });`,
  }, async (t) => {
    const { page, ok } = t, ko = lang === "ko", w = (k, e) => (ko ? k : e);
    await t.row("s1").click();
    const top = page.locator("[data-branch-button]"), side = page.locator("[data-branch-side]"), ask = page.getByRole("dialog"), result = page.locator("[data-branch-result]");
    const menu = page.getByRole("menu", { name: w("브랜치와 Git 작업", "Branches and Git actions") });
    const row = (n) => menu.locator(`[data-branch="${n}"]`), item = (box, n) => box.getByRole("menuitem", { name: n });
    const acts = async () => (await t.calls("git_act")).map((c) => c.action), last = async () => (await acts()).at(-1) ?? null;
    const words = async (box) => (await box.getByRole("menuitem").allInnerTexts()).map((x) => x.replace(/\s+/g, " ").trim());
    const inside = (box) => box.evaluate((e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; });
    ok("the branch is a button", /main/.test(await top.innerText()));
    await top.click();
    await row("main").waitFor();
    await t.look("menu");
    ok("the everyday things come first", (await words(menu)).slice(0, 4).join("|") === w("업데이트 새 커밋 1개|커밋… 파일 6개|푸시 커밋 2개|새 브랜치…", "Update 1 new|Commit… 6 file(s)|Push 2 commit(s)|New branch…"), await words(menu));
    ok("then the branches, the one in use first", (await menu.locator("[data-branch]").evaluateAll((all) => all.map((e) => e.dataset.branch))).join() === "main,feature/pay,done,origin/main,origin/fix");
    await row("feature/pay").click();
    await side.waitFor();
    ok("one of them shows what can be done with it", (await words(side)).join("|") === w("이 브랜치로 이동|여기서 새 브랜치 만들기…|main에 병합…|main 브랜치를 이 위로 rebase…|이름 바꾸기…|삭제…", "Switch to it|New branch from here…|Merge into main…|Rebase main onto it…|Rename…|Delete…"), await words(side));
    ok("both are inside the window", (await inside(menu)) && (await inside(side)));
    await t.look("side");
    await row("done").click();
    ok("nothing is offered that could not be done", !(await words(side)).some((x) => /병합|rebase|Merge|Rebase/.test(x)), await words(side));
    await row("feature/pay").click();
    await item(side, w("main에 병합…", "Merge into main…")).click();
    ok("merging asks first", await until(async () => /Show the price with tax/.test(await ask.innerText()), 3));
    ok("the question has the cursor", await ask.evaluate((e) => e.contains(document.activeElement)));
    await ask.getByRole("button", { name: w("병합", "Merge"), exact: true }).click();
    ok("then merges", await until(async () => (await last())?.kind === "merge" && (await last()).target === "refs/heads/feature/pay", 3), await last());
    ok("and says so under the branch", await until(async () => new RegExp(w("병합했습니다", "Merged feature/pay")).test(await result.innerText()), 3));
    await t.look("done");
    await result.getByRole("button", { name: w("취소", "Undo") }).click();
    ok("it can be taken back there", await until(async () => (await t.calls("git_act_undo"))[0]?.undo?.of === "merge", 3));

    // Only with the keyboard.
    await top.click();
    await row("main").waitFor();
    await page.keyboard.type("pay");
    ok("typing finds a branch", await until(async () => (await menu.locator("[data-branch]").count()) === 1, 2));
    await page.keyboard.press("Enter");
    ok("Enter opens it", await until(() => side.evaluate((e) => e.contains(document.activeElement)).catch(() => false), 2));
    await page.keyboard.press("ArrowLeft");
    ok("left goes back to it", await until(async () => !(await side.isVisible()) && (await row("feature/pay").evaluate((e) => e === document.activeElement)), 2));
    await page.keyboard.press("ArrowRight");
    await until(() => side.evaluate((e) => e.contains(document.activeElement)).catch(() => false), 2);
    await page.keyboard.press("Enter");
    ok("and the first thing is done", await until(async () => (await last())?.kind === "switch" && (await last()).name === "feature/pay", 3), await last());
    await top.click();
    await row("main").waitFor();
    await page.keyboard.press("Escape");
    ok("Esc closes it", await until(async () => !(await menu.isVisible()), 2));
    ok("nothing of this was typed into the terminal", (await t.calls("write_session")).every((c) => !/pay/.test(JSON.stringify(c))));

    // Both sides have new commits.
    await top.click();
    await item(menu, new RegExp(`^${w("업데이트", "Update")}`)).click();
    ok("updating looks at the remote first", await until(async () => (await last())?.kind === "fetch", 3), await last());
    ok("and asks how to join them", await until(async () => /origin\/main/.test(await ask.innerText()) && (await ask.getByRole("button", { name: /^Rebase/ }).isEnabled()), 3), await ask.innerText().catch(() => ""));
    await t.look("apart");
    await ask.getByRole("button", { name: new RegExp(`^${w("병합", "Merge")}`) }).click();
    ok("then joins them", await until(async () => (await last())?.kind === "merge" && (await last()).target === "refs/remotes/origin/main", 3), await last());
    await page.evaluate(() => (window.__git.sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 3 }));
    await top.click();
    await item(menu, new RegExp(`^${w("업데이트", "Update")}`)).click();
    ok("with new commits only there it just pulls", await until(async () => (await last())?.kind === "pull", 3), await last());
    await page.evaluate(() => (window.__git.sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 }));
    await until(async () => result.isVisible(), 3);
    await top.click();
    await item(menu, new RegExp(`^${w("업데이트", "Update")}`)).click();
    ok("and says when there is nothing new", await until(async () => new RegExp(w("새 커밋이 없습니다", "no new commits")).test(await result.innerText()), 3));
    await top.click();
    ok("nothing to push can't be pushed", await until(() => item(menu, new RegExp(`^${w("푸시", "Push")}`)).isDisabled(), 3));
    await item(menu, new RegExp(`^${w("커밋", "Commit")}`)).click();
    ok("committing puts the cursor into the message", await until(() => page.evaluate(() => document.activeElement?.hasAttribute("data-commit-message")), 3));

    // Conflicts are solved in the graph.
    await page.evaluate(() => (window.__clash = { kind: "merge", conflicts: ["src/pay.ts"], unsolved: ["src/pay.ts"] }));
    await top.click();
    await row("feature/pay").click();
    await item(side, w("main에 병합…", "Merge into main…")).click();
    await ask.getByRole("button", { name: w("병합", "Merge"), exact: true }).click();
    ok("a conflict opens where it is solved", await until(() => page.getByRole("region", { name: w("충돌", "Conflicts") }).isVisible(), 4));
    await t.look("conflict");
    await top.click();
    ok("until then the others wait and say why", (await until(() => item(menu, new RegExp(`^${w("업데이트", "Update")}`)).isDisabled(), 3)) && new RegExp(w("먼저 마무리", "Finish it")).test(await menu.innerText()), await menu.innerText());
  })),

  // Pressing the lit Preview again was the only way to the editor, and nothing said so.
  ...["en", "ko"].map((lang) => test(`preview-edit-${lang}`, { lang }, async (t) => {
    const { page, ok } = t, w = (k, e) => (lang === "ko" ? k : e);
    await t.row("s1").click();
    await t.button(w("탐색", "Files")).click();
    await page.getByText("README.md").first().click();
    const edit = t.button(w("편집", "Edit")), show = page.getByRole("group", { name: w("보기", "Show") }).getByRole("button", { name: w("미리보기", "Preview") });
    await show.waitFor();
    ok("a document opens as what it is", (await show.getAttribute("aria-pressed")) === "true" && (await edit.getAttribute("aria-pressed")) === "false");
    await edit.click();
    ok("Edit has the cursor in the text", await until(() => page.evaluate(() => document.activeElement?.classList.contains("cm-content")), 3));
    await page.keyboard.type("HELLO");
    ok("what is typed is saved", await until(async () => (await t.calls("write_project_file")).some((c) => /HELLO/.test(c.content)), 4));
    await t.look("edit");
    await show.click();
    ok("and is in the preview", await until(async () => /HELLO/.test(await page.locator(".reynr-prose").filter({ visible: true }).last().innerText()), 3));
    const compare = page.getByRole("button", { name: w("비교", "Compare") }).filter({ visible: true });
    if (await compare.count()) {
      await compare.click();
      await edit.click();
      ok("Edit leaves the comparison too", (await edit.getAttribute("aria-pressed")) === "true");
    }
  })),

  test("git-actions", {
    setup: `const s = Math.floor(Date.now()/1000), c = (id, ago, parents, title, refs = []) => ({ id: id.repeat(40), parents: parents.map((p) => p.repeat(40)), time: s - ago*60, title, author: "Minsu", mine: true, refs, turns: [] });
      window.__git = { doing: null, sync: { remote: true, upstream: "origin/main", ahead: 2, behind: 1 } };
      __demo.graph = () => ({ more: false, ...window.__git,
        commits: [c("a", 8, ["d"], "Show the price with tax", [{ name: "feature/pay", kind: "branch" }]), c("b", 10, ["d"], "Add the sign-in screen", [{ name: "main", kind: "branch" }]), c("e", 20, ["d"], "Their fix", [{ name: "origin/fix", kind: "remote" }]), c("d", 50, [], "Set up the project")],
        folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }], running: [] });
      __demo.gitPreview = (a) => window.__seen ?? { commits: ["Show the price with tax"], count: 1, files: 2, conflicts: [], pushed: false, dirty: false };
      __demo.gitAct = (a) => { if (a.kind === "merge" && window.__clash) window.__git.doing = window.__clash; else if (a.kind === "abort" || a.kind === "continue") window.__git.doing = null; return { doing: window.__git.doing, undo: window.__git.doing || a.kind === "abort" ? null : { of: a.kind } }; };`,
  }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await t.button("History").click();
    const graph = page.locator("[data-graph]"), bar = page.locator("[data-git-bar]"), menu = page.getByRole("menu"), ask = page.getByRole("dialog");
    await graph.waitFor();
    const acts = async () => (await t.calls("git_act")).map((c) => c.action);
    const last = async () => (await acts()).at(-1) ?? null;
    const row = (x) => graph.locator("[data-node]").filter({ has: page.locator(`button[title*="${x}"]`) }).first();
    // The WebKit of the Mac on GitHub ends each with a line break.
    const items = async () => (await menu.getByRole("menuitem").allInnerTexts()).map((x) => x.trim());
    const openRow = async (x) => { await row(x).click({ button: "right" }); await until(() => menu.isVisible(), 3); };
    ok("says where it is and what waits on both sides", /main/.test(await bar.innerText()) && /Update 1/.test(await bar.innerText()) && /Push 2/.test(await bar.innerText()), await bar.innerText());
    await openRow("Show the price with tax");
    const other = await items();
    ok("a commit of another branch can be joined in every way", ["Switch to feature/pay", "New branch from here…", "Cherry-pick this commit into main…", "Merge feature/pay into main…", "Rebase main onto feature/pay…", "Rename feature/pay…", "Delete feature/pay…"].every((x) => other.includes(x)), other);
    await t.look("menu");
    await menu.getByRole("menuitem", { name: "Merge feature/pay into main…" }).click();
    ok("first it shows what comes in", await until(async () => /1 commit\(s\), 2 file\(s\)/.test(await ask.innerText()) && /Show the price with tax/.test(await ask.innerText()), 3), await ask.innerText().catch(() => ""));
    ok("nothing has happened yet", (await acts()).length === 0);
    await t.look("ask");
    await ask.getByRole("button", { name: "Merge", exact: true }).click();
    ok("then merges", await until(async () => (await last())?.kind === "merge" && (await last()).target === "refs/heads/feature/pay", 3), await last());
    await page.getByText("Merged feature/pay").waitFor({ timeout: 3000 }).catch(() => {});
    await t.look("done");
    await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
    ok("and takes it back", await until(async () => (await t.calls("git_act_undo"))[0]?.undo?.of === "merge", 3));
    await openRow("Add the sign-in screen");
    const own = await items();
    ok("a commit of this branch can be reverted, not joined to itself", own.includes("Revert this commit…") && !own.some((x) => /^(Merge|Rebase|Delete|Cherry)/.test(x)), own);
    await menu.getByRole("menuitem", { name: "New branch from here…" }).click();
    await ask.getByRole("textbox").fill("try/new");
    await ask.getByRole("textbox").press("Enter");
    ok("makes a branch", await until(async () => (await last())?.kind === "branchNew" && (await last()).name === "try/new" && (await last()).switch === true, 3), await last());
    await openRow("Their fix");
    ok("a branch of the remote can be opened, not deleted", (await items()).includes("Switch to origin/fix") && !(await items()).some((x) => x.startsWith("Delete")), await items());
    await page.keyboard.press("Escape");
    await page.evaluate(() => (window.__seen = { commits: ["Add the sign-in screen"], count: 1, files: 1, conflicts: [], pushed: true, dirty: false }));
    await openRow("Show the price with tax");
    await menu.getByRole("menuitem", { name: /^Rebase/ }).click();
    ok("pushed commits are not rewritten", (await until(async () => /already pushed/.test(await ask.innerText()), 3)) && (await ask.getByRole("button", { name: "Rebase", exact: true }).isDisabled()), await ask.innerText().catch(() => ""));
    await page.keyboard.press("Escape");
    await page.evaluate(() => { window.__seen = { commits: ["Show the price with tax"], count: 1, files: 2, conflicts: ["src/pay.ts"], pushed: false, dirty: false }; window.__clash = { kind: "merge", conflicts: ["src/pay.ts", "src/tax.ts"], unsolved: ["src/pay.ts"] }; });
    await openRow("Show the price with tax");
    await menu.getByRole("menuitem", { name: /^Merge/ }).click();
    ok("a conflict is told before", await until(async () => /src\/pay\.ts/.test(await ask.innerText()), 3), await ask.innerText().catch(() => ""));
    await ask.getByRole("button", { name: "Merge", exact: true }).click();
    const clash = page.getByRole("region", { name: "Conflicts" });
    ok("then it says what is left to solve", await until(async () => /1 file\(s\) changed on both sides/.test(await clash.innerText()), 4), await clash.innerText().catch(() => ""));
    await t.look("conflict");
    await openRow("Add the sign-in screen");
    await menu.getByRole("menuitem", { name: /^Revert/ }).click();
    ok("what has to wait says why", await until(async () => /Finish it or give it up first/.test(await ask.innerText()), 3) && (await ask.getByRole("button", { name: "Revert", exact: true }).isDisabled()), await ask.innerText().catch(() => ""));
    await page.keyboard.press("Escape");
    ok("it can't be finished with marks in a file", await clash.getByRole("button", { name: "Finish" }).isDisabled());
    await clash.getByRole("button", { name: "Give up" }).click();
    ok("it can be given up", await until(async () => (await last())?.kind === "abort" && !(await clash.isVisible()), 4), await last());
    ok("nothing is wider than the panel", await graph.evaluate((e) => e.scrollWidth <= e.clientWidth));
  }),
  // Uncommitted changes were shown here, but nothing said where to commit, or why Push was off.
  test("graph-commit", {
    setup: `const at = Math.floor(Date.now()/1000) - 2500; window.__sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 };
      __demo.graph = () => ({ more: false, doing: null, sync: window.__sync, commits: [{ id: "b".repeat(40), parents: [], time: at, title: "Initial commit", author: "Minsu", mine: true, refs: [{ name: "main", kind: "branch" }], turns: [] }], folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }], running: [] });`,
  }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    const bar = page.locator("[data-git-bar]"), message = page.locator("[data-commit-message]"), note = page.locator("[data-push-note]");
    const commit = bar.getByRole("button", { name: /^Commit/ }), push = bar.getByRole("button", { name: /^Push/ });
    const typing = () => until(() => message.evaluate((e) => e === document.activeElement).catch(() => false), 3);
    await t.button("History").click();
    await bar.waitFor();
    ok("says how many files can be committed", await until(async () => /^Commit [1-9]/.test((await commit.innerText()).trim()), 3), await commit.innerText());
    ok("Commit is left of Push", (await commit.boundingBox()).x < (await push.boundingBox()).x);
    ok("says why nothing can be pushed", (await push.isDisabled()) && (await note.innerText()).trim() === "Commit first, then push.", await note.allInnerTexts());
    ok("nothing of the bar is cut off", await bar.evaluate((e) => e.scrollWidth <= e.clientWidth));
    await t.look("bar");
    await commit.click();
    ok("Commit opens the message, with the cursor in it", await typing());
    await t.button("History").click();
    await page.locator("[data-graph]").getByText("Uncommitted changes").click();
    ok("so does a press on the changes", await typing());
    await message.fill("push test");
    await page.getByRole("button", { name: "Commit", exact: true }).click();
    ok("and it is committed there", await until(async () => (await t.calls("git_commit_and_push")).length === 1, 3));
    await page.evaluate(() => (window.__sync = { ...window.__sync, ahead: 1 }));
    await t.button("History").click();
    ok("then it can be pushed", (await until(async () => /^Push 1/.test((await push.innerText()).trim()) && !(await push.isDisabled()), 8)) && (await note.count()) === 0);
    // The same name and the same thing as in the menu of the branch.
    await page.evaluate(() => { window.__sync = { ...window.__sync, ahead: 0 }; window.__demo.branches = () => ({ root: window.__demo.P, head: "b".repeat(40), folders: [{ root: window.__demo.P, head: "b".repeat(40), branch: "main" }], branches: [], doing: null, sync: { ...window.__sync, behind: 1 } }); });
    const before = (await t.calls("git_act")).length;
    await bar.getByRole("button", { name: /^Update/ }).click();
    ok("Update looks for new commits and gets them", await until(async () => (await t.calls("git_act")).slice(before).map((c) => c.action.kind).join() === "fetch,pull", 4), (await t.calls("git_act")).map((c) => c.action.kind));
  }),
  test("graph-commit-nothing", {
    setup: `window.__sync = { remote: true, upstream: "origin/main", ahead: 0, behind: 0 };
      __demo.graph = () => ({ more: false, doing: null, sync: window.__sync, commits: [{ id: "b".repeat(40), parents: [], time: 1700000000, title: "Initial commit", author: "Minsu", mine: true, refs: [], turns: [] }], folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }], running: [] });
      const ask = window.__TAURI_INTERNALS__.invoke; window.__TAURI_INTERNALS__.invoke = async (name, ...rest) => name === "git_status" ? { is_repo: true, branch: "main", files: [] } : ask(name, ...rest);`,
  }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await t.button("History").click();
    const bar = page.locator("[data-git-bar]"), note = page.locator("[data-push-note]");
    await bar.waitFor();
    ok("without changes there is nothing to commit", await until(() => bar.getByRole("button", { name: /^Commit/ }).isDisabled(), 3));
    ok("nor to push, and it says so", (await note.innerText()).trim() === "There is no commit to push.", await note.allInnerTexts());
    await page.evaluate(() => (window.__sync = { remote: false, upstream: null, ahead: 0, behind: 0 }));
    ok("without a remote nothing is said of pushing", await until(async () => (await note.count()) === 0 && (await bar.getByRole("button", { name: /^Push/ }).count()) === 0, 8));
    ok("but committing stays", await bar.getByRole("button", { name: /^Commit/ }).isVisible());
  }),
  test("graphics-lost", {
    setup: `window.__gl = []; const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { const c = get.call(this, type, ...rest); if (/webgl/.test(type) && c) window.__gl.push(c); return c; };`,
  }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__gl.forEach((c) => c.getExtension("WEBGL_lose_context")?.loseContext()));
    // Without WebGL the terminal writes its rows as elements.
    const rows = page.locator(".xterm-rows").filter({ visible: true, hasText: "Built the sign-in screen." });
    ok("the terminal still shows its text", await until(async () => (await rows.count()) === 1, 10), await rows.count());
  }),

  // Commits, branches and a task's folder around the three records of the demo.
  test("graph", {
    setup: `const s = Math.floor(Date.now()/1000), c = (id, ago, parents, title, more) => ({ id: id.repeat(40), parents: parents.map((p) => p.repeat(40)), time: s - ago*60, title, author: "Minsu", mine: true, refs: [], turns: [], ...more });
      const F = __demo.turns[2].files;
      __demo.commitFiles = { ["b".repeat(40)]: { files: F.slice(0, 1) }, ["d".repeat(40)]: { files: F } };
      __demo.graph = () => ({ more: true,
        commits: [
          c("a", 8, ["b"], "Show the price with tax", { refs: [{ name: "feature/pay", kind: "branch" }], author: "Jiwoo", mine: false }),
          c("b", 10, ["d"], "Add the sign-in screen", { refs: [{ name: "main", kind: "branch" }], turns: [{ ref_name: "refs/reynr/turns/t1", whole: false }] }),
          c("d", 50, ["e", "f"], "Merge the new layout", { refs: [{ name: "v1.2.0", kind: "tag" }] }),
          c("f", 70, ["e"], "New layout"),
          c("e", 90, ["0"], "Set up the project"),
        ],
        folders: [{ root: __demo.P, head: "b".repeat(40), branch: "main" }, { root: "/w/pay", head: "a".repeat(40), branch: "feature/pay" }],
        running: [{ kind: "turn", title: "Fix the coupon", command: "codex", session: "s9", root: "/w/pay", started_ms: Date.now(), ended_ms: 0, files: 0, names: [], together: [], interrupted: false }] });`,
  }, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await t.button("History").click();
    const graph = page.locator("[data-graph]");
    await graph.waitFor();
    const titles = () => graph.locator("[data-node] > button").evaluateAll((all) => all.map((b) => b.title));
    const list = await titles();
    const at = (x) => list.findIndex((y) => y.includes(x));
    ok("what isn't committed is on top of its branch", at("Uncommitted changes") >= 0 && at("Uncommitted changes") < at("checkout.ts") && at("checkout.ts") < at("Pricing.tsx") && at("Pricing.tsx") < at("Add the sign-in screen"), list);
    ok("the work that goes on is on its own branch", at("Fix the coupon") >= 0 && at("Fix the coupon") < at("Show the price with tax"), list);
    ok("a task that was committed is in its commit only", !list.some((x) => x.startsWith("login")), list);
    ok("shows branches and tags", /main/.test(await graph.innerText()) && /v1\.2\.0/.test(await graph.innerText()));
    const colors = await graph.locator("svg path[d*='V']").evaluateAll((all) => [...new Set(all.map((e) => getComputedStyle(e).stroke))]);
    ok("every branch has a colour of its own", colors.length >= 3, colors);
    if (pictures) await page.screenshot({ path: join(pictures, "graph-view.png") });
    const row = (x) => graph.locator("[data-node]").filter({ has: page.locator(`button[title*="${x}"]`) }).first();
    await row("Add the sign-in screen").locator("button").first().click();
    ok("opens the files of a commit", await until(async () => (await t.calls("git_checkpoint_changes")).some((c) => c.refName === "b".repeat(40) && !c.since)));
    await graph.getByText("Tasks in this commit").waitFor();
    await graph.locator('button[title*="Show changed files"]').first().click();
    await graph.getByRole("button", { name: "Undo only this task" }).waitFor();
    if (pictures) await page.screenshot({ path: join(pictures, "graph-open.png") });
    ok("nothing is wider than the panel", await graph.evaluate((e) => e.scrollWidth <= e.clientWidth), await graph.evaluate((e) => [e.scrollWidth, e.clientWidth]));
    await graph.getByRole("button", { name: "Undo only this task" }).click();
    ok("undoes one task of a commit", await until(async () => (await t.calls("git_undo_turn"))[0]?.refName === "refs/reynr/turns/t1"));
    ok("the undo joins the graph", await until(async () => (await titles()).some((x) => x.startsWith("Undid"))));
    await row("Merge the new layout").locator("button").first().click();
    await row("Merge the new layout").locator('button[title*="Compare side by side"]').first().click();
    ok("compares a file of a commit", await until(async () => (await t.calls("git_checkpoint_file")).some((c) => c.refName === "d".repeat(40))));
    await page.getByText("Before the commit").waitFor();
    await graph.getByRole("button", { name: "Show older commits" }).click();
    ok("reads older commits", await until(async () => (await t.calls("git_graph")).some((c) => c.limit === 400)));
    await page.getByRole("button", { name: "List", exact: true }).click();
    ok("the list is still there", await until(async () => (await graph.count()) === 0 && (await page.locator('button[title*="Show changed files"]').count()) >= 3));
    await page.reload();
    await t.row("s1").click();
    await t.button("History").click();
    ok("the choice is kept", (await page.getByRole("button", { name: "List", exact: true }).getAttribute("aria-pressed")) === "true");
  }),

  test("tell-history", {}, async (t) => {
    const { page, ok } = t;
    await t.row("s1").click();
    await t.button("History").click();
    await page.getByText("checkout.ts").filter({ visible: true }).first().click();
    await t.button("Undo only this task").click();
    await t.button("Tell the agent").click();
    const box = page.getByRole("textbox", { name: "Your message" }).filter({ visible: true });
    ok("opens the agent that did it, with the message", await until(async () => (await box.count()) === 1 && /checkout\.test\.ts/.test(await box.inputValue())));
    ok("as the task in front", (await page.evaluate(() => document.querySelector("aside [aria-current]")?.closest("[data-order]")?.dataset.order)) === "s3");
  }),

  test("large", { setup: "__demo.large=[{path:'data/dump.bin',bytes:104857600,untracked:true},{path:'design.psd',bytes:31457280,untracked:false}]" }, async (t) => {
    const { page, ok } = t;
    await t.button(/^Changes/).click();
    const note = page.getByRole("region", { name: "Large files" });
    await note.waitFor();
    ok("shows names and sizes", /dump\.bin\s*100MB[\s\S]*design\.psd\s*30MB/.test(await note.innerText()), await note.innerText());
    ok("only new files can be left out", (await note.getByRole("button", { name: "Add to .gitignore" }).count()) === 1);
    if (pictures) await page.screenshot({ path: join(pictures, "large-files.png") });
    await note.getByRole("button", { name: "Add to .gitignore" }).click();
    ok("asks for that file", await until(async () => (await t.calls("git_ignore_file"))[0]?.filePath === "data/dump.bin"));
    ok("it leaves the list", await until(async () => !(await note.innerText()).includes("dump.bin")));
    await note.getByRole("button", { name: "Leave as is" }).click();
    ok("can be left as is", await until(async () => (await note.count()) === 0));
  }),

  test("update", { settings: { checkUpdates: true }, setup: "__demo.canUpdate=true" }, async (t) => {
    const { page, ok } = t;
    await t.button("Update v99.0.0").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    ok("nothing starts by itself", (await t.calls("install_update")).length === 0);
    if (pictures) await page.screenshot({ path: join(pictures, "update-dialog.png") });
    await dialog.getByRole("button", { name: "Update now" }).click();
    ok("shows how far it is", await until(async () => /50%/.test(await dialog.innerText())), await dialog.innerText());
    await page.keyboard.press("Escape");
    ok("stays open while it downloads", await dialog.isVisible());
    await page.evaluate(() => window.__demo.failUpdate());
    ok("says when it failed", await until(async () => /Could not update: bad signature/.test(await dialog.innerText())), await dialog.innerText());
    ok("offers the download page", await dialog.getByRole("button", { name: "Download it yourself" }).isVisible());
  }),

  // Once for each version, where it covers nothing.
  test("update-notice", { settings: { checkUpdates: true }, setup: "__demo.canUpdate=true" }, async (t) => {
    const { page, ok } = t, notice = page.locator("[data-update-notice]");
    await until(() => notice.isVisible(), 5);
    ok("says which version is out", /99\.0\.0/.test(await notice.innerText()), await notice.innerText());
    ok("it stands in the list at the left", await notice.evaluate((e) => Boolean(e.closest("aside"))));
    await t.look("shown");
    await notice.getByRole("button", { name: "What's new" }).click();
    ok("shows what changed", await until(async () => /releases\/tag\/v99/.test((await t.calls("plugin:opener|open_url"))[0]?.url ?? ""), 3));
    await notice.getByRole("button", { name: "Later" }).click();
    ok("goes when put off", await until(async () => (await notice.count()) === 0, 2));
    ok("the button at the top stays", await t.button("Update v99.0.0").isVisible());
    await page.evaluate(() => localStorage.setItem("kept", localStorage.getItem("reynr.updateNoticed.v1")));
    ok("nothing was downloaded", (await t.calls("install_update")).length === 0);
    ok("it is remembered for this version", (await page.evaluate(() => localStorage.getItem("kept"))) === '"99.0.0"');
  }),
  test("update-notice-start", { settings: { checkUpdates: true }, setup: "__demo.canUpdate=true" }, async (t) => {
    const notice = t.page.locator("[data-update-notice]");
    await notice.getByRole("button", { name: "Update", exact: true }).click();
    t.ok("opens the same question as the button at the top", await until(() => t.page.getByRole("dialog").isVisible(), 3));
    t.ok("and goes", (await notice.count()) === 0);
  }),
  test("update-notice-again", { settings: { checkUpdates: true }, setup: `localStorage.setItem("reynr.updateNoticed.v1", '"99.0.0"')` }, async (t) => {
    await t.button("Update v99.0.0").waitFor();
    t.ok("a version that was put off says nothing again", (await t.page.locator("[data-update-notice]").count()) === 0);
  }),

  // A task in its own workspace is refused another one, so that is not suggested there.
  test("team-own-copy", { setup: `localStorage.setItem("reynr.collab.v1", '["p1"]'); window.__demo.own = () => true; window.__demo.files = []; window.__demo.guided = ["s1"]` }, async (t) => {
    const { page, ok } = t, examples = page.locator("[data-team-examples] button");
    await t.row("s1").click();
    await t.button("Team").click();
    ok("three in the project folder", await until(async () => (await examples.count()) === 3, 5), await examples.count());
    await page.locator("aside").first().getByRole("button", { name: /^shop: / }).click();
    const dialog = page.locator(".reynr-overlay .reynr-dialog");
    await until(() => dialog.getByRole("checkbox", { name: /isolated workspace/ }).isChecked());
    await dialog.getByRole("button", { name: "Start Task" }).click();
    await until(async () => (await t.calls("spawn_session")).some((c) => JSON.stringify(c).includes('"/w/task-7"')));
    const id = JSON.stringify((await t.calls("spawn_session")).at(-1)).match(/"session_?[iI]d":"([^"]+)"/)?.[1];
    await page.evaluate((id) => window.__demo.guided.push(id), id);
    await t.button("Team").click();
    ok("two in a workspace", await until(async () => (await examples.count()) === 2, 6), [id, await examples.allInnerTexts()]);
    ok("none asks for a workspace", !(await examples.allInnerTexts()).join().includes("isolated"));
  }),

  // Work can be handed over from where it is explained, and the examples go into the message box.
  ...["en", "ko"].map((lang) => test(`team-${lang}`, { lang, setup: `localStorage.setItem("reynr.collab.v1", '["p1"]'); window.__demo.guided = ["s1"]` }, async (t) => {
    const { page, ok } = t, w = (k, e) => (lang === "ko" ? k : e);
    await t.row("s1").click();
    await t.button(w("협업", "Team")).click();
    await page.getByRole("button", { name: w("지금 작업에서 맡기기…", "Hand over from this task…") }).click();
    ok("the window to hand over opens", await until(() => page.getByRole("dialog", { name: w("다른 작업에 맡기기", "Hand over to another task") }).isVisible(), 3));
    await page.keyboard.press("Escape");
    const first = page.locator("[data-team-examples] button").first();
    await until(() => first.isVisible(), 3);
    const text = (await first.innerText()).trim();
    await t.look("examples");
    const typed = (await t.calls("write_session")).length;
    await first.click();
    const box = page.getByRole("textbox", { name: (lang === "ko" ? KO : EN).box }).filter({ visible: true });
    ok("an example goes into the message box", await until(async () => (await box.inputValue()) === text, 3), [text, await box.inputValue().catch(() => null)]);
    ok("and is not sent", (await t.calls("prompt_session")).length === 0 && (await t.calls("write_session")).slice(typed).every((c) => !JSON.stringify(c).includes(text.slice(0, 12))));
  })),

  // The model was read from a file more than once a second while nothing happened.
  test("rest", {}, async (t) => {
    const { page, ok } = t;
    await t.row("s3").click();
    await t.button("Chat").click();
    await until(async () => (await t.calls("shown_model")).length > 0, 5);
    ok("the model is read", (await t.calls("shown_model")).length > 0);
    await page.waitForTimeout(5000);
    const before = (await t.calls("shown_model")).length;
    await page.waitForTimeout(5000);
    ok("hardly again while the screen stands still", (await t.calls("shown_model")).length - before <= 1, (await t.calls("shown_model")).length - before);
    const still = (await t.calls("shown_model")).length;
    await page.evaluate(() => window.__demo.out("s3", " "));
    ok("soon again once it changed", await until(async () => (await t.calls("shown_model")).length > still, 3));
  }),

  test("update-by-hand", { settings: { checkUpdates: true } }, async (t) => {
    await t.button("Update v99.0.0").click();
    t.ok("opens the page when it cannot replace itself", await until(async () => (await t.calls("plugin:opener|open_url"))[0]?.url === "https://reynr.dev/download/"));
  }),

  test("report", {}, async (t) => {
    const { page, ok } = t;
    await page.evaluate(() => {
      window.__demo.calls.length = 0;
      window.dispatchEvent(new ErrorEvent("error", { message: "boom in /Users/me/projects/secret" }));
    });
    await t.button("Settings").click();
    await t.button("General").click();
    await t.button("Show").click();
    const text = page.getByRole("textbox", { name: "What to send" });
    ok("says what is needed", await until(async () => /macOS 27\.2[\s\S]*Claude Code[\s\S]*boom in \/Users\/…/.test(await text.inputValue())), await text.inputValue());
    ok("without names of folders", !(await text.inputValue()).includes("secret"));
    await page.getByRole("button", { name: "Write an issue" }).click();
    const opened = async () => (await t.calls("plugin:opener|open_url"))[0]?.url ?? "";
    ok("the page gets the version only", await until(async () => /new\?template=bug\.yml&version=v[\d.]+$/.test(await opened())), await opened());
  }),

  ...["en", "ko"].map((lang) =>
    test(`windows-${lang}`, { lang, width: 900 }, async (t) => {
      const { page, ok } = t;
      await t.button(lang === "ko" ? "설정" : "Settings").click();
      const dialog = page.getByRole("dialog");
      const pages = dialog.locator("nav button");
      for (let i = 0; i < (await pages.count()); i++) {
        await pages.nth(i).click();
        const fits = await dialog.evaluate((d) => [...d.querySelectorAll("button, input, select")].every((e) => e.getBoundingClientRect().right <= d.getBoundingClientRect().right + 1));
        ok(`settings page ${i + 1} fits`, fits);
      }
      await page.keyboard.press("Escape");
      ok("Escape closes it", await until(async () => (await dialog.count()) === 0));
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      ok("the command list opens", await until(async () => (await page.getByRole("dialog").count()) === 1));
      await page.keyboard.type(lang === "ko" ? "문제 알리기" : "Report a problem");
      await page.keyboard.press("Enter");
      ok("a command runs from it", await until(() => page.getByRole("dialog", { name: lang === "ko" ? "문제 알리기" : "Report a problem" }).isVisible()));
      await page.keyboard.press("Escape");
      await page.keyboard.type("x");
      const width = async () => (await page.locator("aside").first().boundingBox()).width;
      const was = await width();
      await page.mouse.move(was + 9, 400);
      await page.mouse.down();
      await page.mouse.move(was - 31, 400, { steps: 4 });
      await page.mouse.up();
      ok("the side panel can be dragged", await until(async () => (await width()) < was - 20), [was, await width()]);
    })
  ),
]);

await browser.close();
server.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
