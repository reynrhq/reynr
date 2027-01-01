// Takes the pictures of the homepage from the real screens, with example data.
// npx vite build --outDir <folder> && node scripts/site-pictures.mjs <folder> [where to put them]
import { createServer } from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(join(root, "e2e/x.js"))("playwright-core");
const dist = process.argv[2];
const out = process.argv[3] ?? join(root, "site/img");
mkdirSync(out, { recursive: true });

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = join(dist, decodeURIComponent(new URL(req.url, "http://x").pathname));
  const file = statSync(path, { throwIfNoEntry: false })?.isFile() ? path : join(dist, "index.html");
  res.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
  res.end(readFileSync(file));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;
const fake = readFileSync(join(root, "e2e/fake-app.js"), "utf8");
const app = fake.slice(fake.indexOf("(({lang})"));

/** Runs in the page: conversations of their own for each task. */
function talk(ko) {
  const D = window.__demo;
  const at = (turn, s) => new Date(turn.turn.started_ms + s * 1000).toISOString();
  const [pay, price, login] = D.turns;
  const step = (kind, label, detail, turn, a, b) => ({ kind, label, detail, at: at(turn, a), ended: b === null ? null : at(turn, b), failed: false });
  const one = (turn, prompt, reply, steps, done = true) => [{ prompt, reply, at: at(turn, 0), ended: done ? at(turn, 90) : null, from: 0, tools: steps.length, steps, helpers: [] }];
  const all = {
    s3: one(pay, ko ? "쿠폰을 쓰면 결제 금액이 틀려. 고쳐 줘." : "The total is wrong when a coupon is used. Fix it.",
      ko ? "할인을 합계에 **먼저** 적용하도록 고쳤습니다. 장바구니가 비어 있으면 결제를 시작하지 않습니다.\n\n테스트 24개가 모두 통과했습니다." : "The discount now comes off the subtotal **first**, and an empty cart no longer starts a payment.\n\nAll 24 tests pass.",
      [step("read", "src/lib/checkout.ts", null, pay, 2, 4), step("edit", "src/lib/checkout.ts", null, pay, 20, 24), step("edit", "src/lib/checkout.test.ts", null, pay, 40, 48), step("run", "npm test", null, pay, 60, 80)]),
    s2: one(price, ko ? "가격표를 요금제 3개로 다시 써 줘." : "Rewrite the pricing page with three plans.",
      ko ? "요금제를 **Free, Team, Business** 세 개로 줄이고 표를 다시 짰습니다.\n\n- 연간 결제는 표 위에서 바꿉니다\n- 좁은 화면에서는 카드로 보입니다" : "The page now has three plans: **Free, Team and Business**.\n\n- Yearly billing is switched above the table\n- On a narrow screen the plans become cards",
      [step("read", "src/data/plans.ts", null, price, 2, 4), step("edit", "src/data/plans.ts", null, price, 20, 24), step("edit", "src/pages/Pricing.tsx", null, price, 40, 48)]),
    s1: one(login, ko ? "이메일 로그인 화면을 만들어 줘." : "Build an email sign-in screen.",
      ko ? "로그인 화면을 만들었습니다. 메일로 받은 링크를 누르면 로그인됩니다." : "The sign-in screen is ready. People sign in with the link they get by email.",
      [step("edit", "src/pages/Login.tsx", null, login, 20, 24), step("edit", "src/lib/auth.ts", null, login, 40, 48)])
  };
  const quick = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (c, a, ...r) => {
    if (c !== "read_replies") return quick(c, a, ...r);
    const turns = all[a.task];
    return turns ? { id: "c-" + a.task, turns, more: false, end: 1e6 } : null;
  };
}

const browser = await chromium.launch();
async function shoot(name, lang, { width, height, scale = 2 }, run) {
  const ko = lang === "ko";
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, locale: ko ? "ko-KR" : "en-US" });
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(name, lang, e.message));
  await page.route("https://api.github.com/**", (r) => r.abort());
  await page.addInitScript({ content: `if(window===top){window.__settings={palette:"mint"};${app}(${JSON.stringify({ lang })});localStorage.setItem("reynr.projects.v1",JSON.stringify(JSON.parse(localStorage.getItem("reynr.projects.v1")).slice(0,2)));(${talk})(${ko})}` });
  await page.goto(url);
  const row = (id) => page.locator(`aside [data-order="${id}"]`).first();
  await row("p1").waitFor();
  await page.waitForTimeout(700);
  const press = async (en, koText) => page.getByRole("button", { name: ko ? koText : en, exact: true }).filter({ visible: true }).first().click();
  const chat = async () => { for (const b of await page.getByRole("button", { name: ko ? "채팅" : "Chat", exact: true }).filter({ visible: true }).all()) await b.click(); };
  const clip = await run({ page, row, press, chat, ko, text: (en, k) => (ko ? k : en) });
  await page.mouse.move(2, height - 2);
  await page.waitForTimeout(700);
  const file = join(out, `${lang}-${name}.webp`);
  const png = (await page.screenshot({ ...(clip && { clip }) })).toString("base64");
  const webp = await page.evaluate(async (data) => {
    const picture = new Image();
    picture.src = "data:image/png;base64," + data;
    await picture.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height });
    canvas.getContext("2d").drawImage(picture, 0, 0);
    return [canvas.toDataURL("image/webp", 0.9).split(",")[1], picture.width, picture.height];
  }, png);
  writeFileSync(file, Buffer.from(webp[0], "base64"));
  console.log(file, webp[1], webp[2]);
  await context.close();
}

/** Only the part of the window that the picture is about. */
const around = async (page, what, pad = 0) => {
  const boxes = (await Promise.all((await page.locator(what).filter({ visible: true }).all()).map((e) => e.boundingBox()))).filter(Boolean);
  const x = Math.min(...boxes.map((b) => b.x)) - pad, y = Math.min(...boxes.map((b) => b.y)) - pad;
  return { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) + pad - x, height: Math.max(...boxes.map((b) => b.y + b.height)) + pad - y };
};
const whole = { width: 1280, height: 777 };
const shots = (lang) => [
  shoot("run", lang, whole, async ({ page, row, chat, text }) => {
    await row("s3").click();
    await row("s2").click({ button: "right" });
    await page.getByRole("menuitem", { name: text("Open on the right", "오른쪽에 나란히 열기") }).click();
    await page.waitForTimeout(500);
    await chat();
    await page.getByRole("button", { name: text(/^Hide the right panel/, /^오른쪽 패널 닫기/) }).click();
  }),
  // From the list of changes, where a line can be commented on.
  shoot("review", lang, whole, async ({ page, row, text }) => {
    await row("s3").click();
    await page.getByRole("button", { name: text(/^Changes\s*\d/, /^변경\s*\d/) }).filter({ visible: true }).first().click();
    await page.getByText("checkout.ts", { exact: true }).filter({ visible: true }).last().click();
    await page.waitForTimeout(900);
    await page.getByRole("button", { name: text(/^Hide the right panel/, /^오른쪽 패널 닫기/) }).click();
    await page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: /^7$/ }).last().click();
    await page.getByPlaceholder(text("What should change?", "고칠 내용")).pressSequentially(text("What if the coupon is worth more than the cart?", "쿠폰이 합계보다 크면 어떻게 되나요?"));
  }),
  shoot("undo", lang, whole, async ({ page, row, chat, press }) => {
    await row("s3").click();
    await chat();
    await press("History", "기록");
    await page.getByText("Pricing.tsx").filter({ visible: true }).last().click();
  }),
  shoot("graph", lang, { width: 1100, height: 620, scale: 3 }, async ({ page, row, press }) => {
    await row("s3").click();
    await press("History", "기록");
    await page.getByText("Pricing.tsx").filter({ visible: true }).last().click();
    await page.waitForTimeout(500);
    const box = await page.evaluate(() => { const r = document.querySelector("[data-graph]").closest("section, aside, div.rounded-xl, div.rounded-2xl").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    return { x: box.x + 2, y: box.y + 86, width: box.width - 4, height: 420 };
  }),
  // One works, one asks, one is done.
  shoot("list", lang, { width: 1100, height: 620, scale: 3 }, async ({ page, row }) => {
    await row("s3").click();
    await page.evaluate(() => { window.__demo.status("s1", "working"); window.__demo.status("s2", "blocked"); });
    await page.waitForTimeout(900);
    const box = await page.locator("aside").first().boundingBox();
    return { x: box.x, y: 48, width: box.width, height: 400 };
  })
];
await Promise.all(["ko", "en"].flatMap(shots));
await browser.close();
server.close();
