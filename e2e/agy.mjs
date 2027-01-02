/**
 * Antigravity CLI in the chat: its questions before a command and a change, those of its question tool,
 * the slash list, /effort, /model and /resume, stopping and a picture.
 * It has to ask before it runs something and before it changes a file (`toolPermission: "strict"`).
 *
 * `edit`: a command that adds words to a file of the project. `exists`: whether the project has a file.
 * `file`: a file of the project that may be changed: its whole `path`, and how to `write` and `read` it.
 * `copyPicture`: puts a picture into the message box, as pasting does.
 */
export async function agyChat({ id, pane, status, screen, models, ok, until, sleep, edit, exists, file, copyPicture, picture = async () => {} }) {
  const here = pane(id);
  const box = here.getByRole("textbox", { name: "지시 입력" });
  const question = here.getByRole("alert", { name: "에이전트의 확인 질문" });
  const last = () => here.locator(".reynr-chat article").last();
  const rests = (seconds) => until(async () => /idle|done/.test(await status(id)), seconds);
  const say = async (text) => {
    await box.fill(text);
    await box.press("Enter");
  };
  await here.getByRole("button", { name: "채팅", exact: true }).click();
  await until(() => box.isVisible(), 5);

  for (const [file, choice] of [["agy-no.txt", "last"], ["agy-yes.txt", "first"]]) {
    await say(`RUN:${edit} ${file} asked;; agy asks`);
    ok("agy: its question shows in the chat", await until(() => question.isVisible(), 25), [await status(id), await screen(id)]);
    const asks = await question.innerText();
    ok("agy: with the command", asks.includes(file), asks);
    await picture(`agy question ${choice}`);
    await sleep(700);
    await question.locator("li button")[choice]().click();
    ok("agy: the answer is delivered", await until(async () => (await status(id)) !== "blocked", 8), await screen(id));
    await rests(20);
    const ran = Boolean(await until(() => exists(file), choice === "first" ? 8 : 2));
    ok(choice === "first" ? "agy: Yes runs it" : "agy: No does not run it", ran === (choice === "first"), await screen(id));
  }

  for (const choice of ["last", "first"]) {
    file.write("one\ntwo\n");
    await say(`CHANGE:${file.path}|two|three;; agy changes`);
    ok("agy: its question about a change shows in the chat", await until(() => question.isVisible(), 25), [await status(id), await screen(id)]);
    const asks = await question.innerText();
    ok("agy: with the change", /-.*two/.test(asks) && /\+.*three/.test(asks), asks);
    await picture(`agy change ${choice}`);
    await sleep(900);
    await question.locator("li button")[choice]().click();
    await until(async () => (await status(id)) !== "blocked", 8);
    await rests(20);
    const changed = Boolean(await until(() => file.read().includes("three"), choice === "first" ? 8 : 2));
    ok(choice === "first" ? "agy: Yes changes the file" : "agy: No leaves the file as it is", changed === (choice === "first"), [file.read(), await screen(id)]);
  }

  for (const [ask, picks] of [["one", ["새 기능"]], ["many", ["테스트", "정리"]]]) {
    await sleep(1000);
    const from = models().length;
    await say(`ASK:${ask};; agy asks back`);
    ok(`agy: its own question shows in the chat (${ask})`, await until(() => question.isVisible(), 25), [await status(id), await screen(id)]);
    await picture(`agy asks ${ask}`);
    for (const pick of picks) {
      await sleep(900);
      await question.locator("li button").filter({ hasText: pick }).click();
    }
    if (ask === "many") {
      const marked = question.locator('li button[aria-pressed="true"]');
      ok("agy: what was chosen is marked", await until(async () => (await marked.count()) === picks.length, 5), await question.innerText());
      await sleep(900);
      await question.locator("[data-submit]").click();
    }
    await until(async () => (await status(id)) !== "blocked", 8);
    await rests(20);
    ok(`agy: the model gets the answer (${ask})`, await until(() => models().slice(from).includes(`"output":"A1: ${picks.join(", ")}"`), 8), [models().slice(from).slice(-400), await screen(id)]);
  }

  await sleep(1000);
  await box.fill("/mod");
  const list = here.getByRole("listbox", { name: "명령" });
  const model = list.getByRole("option").filter({ hasText: /^\s*\/model/ });
  ok("agy: the slash list shows its commands", await until(() => model.first().isVisible(), 12), [await here.innerText(), await screen(id)]);
  await picture("agy slash list");
  await box.fill("");
  ok("agy: and goes away", await until(async () => (await list.count()) === 0, 5), await here.innerText());
  await sleep(1500);

  const shown = here.locator('.reynr-composer button[title^="모델"]');
  const card = here.locator("[data-list-card]");
  const thought = (await shown.innerText()).trim();
  await say("/effort");
  const steps = card.locator("button[aria-pressed]");
  ok("agy: /effort shows its steps in the chat", await until(async () => (await steps.count()) > 1, 12), [await here.innerText(), await screen(id)]);
  await sleep(1500);
  await picture("agy effort");
  const step = (await card.locator('button[aria-pressed="false"]').first().innerText()).trim();
  await steps.filter({ hasText: step }).first().click();
  ok("agy: a press moves to another step", await until(async () => (await card.locator('button[aria-pressed="true"]').innerText()).includes(step), 8), [step, await card.innerText(), await screen(id)]);
  await sleep(700);
  await here.page().keyboard.press("Enter");
  ok("agy: and Enter keeps it", await until(async () => (await card.count()) === 0 && (await shown.innerText()).trim() !== thought, 12), [thought, step, await shown.innerText(), await screen(id)]);
  await sleep(1500);

  const was = (await shown.innerText()).trim();
  await say("/model");
  const names = card.locator("[data-choice]");
  ok("agy: /model lists the models in the chat", await until(async () => (await names.count()) > 1, 12), [await here.innerText(), await screen(id)]);
  await sleep(1500);
  await picture("agy models");
  const other = card.locator('[data-choice]:not([aria-pressed="true"])').last();
  const wanted = (await other.innerText()).split("\n").map((l) => l.trim()).find((l) => /[a-z]{2}/i.test(l)) ?? "";
  await other.click();
  ok("agy: a press marks another", await until(async () => (await card.locator('[aria-pressed="true"]').innerText()).includes(wanted), 8), [wanted, await card.innerText(), await screen(id)]);
  await sleep(700);
  await here.page().keyboard.press("Enter");
  ok("agy: and Enter takes it", await until(async () => (await card.count()) === 0 && (await shown.innerText()).trim() !== was, 12), [was, wanted, await shown.innerText(), await screen(id)]);
  await sleep(1500);

  await say('RUN:node -e "setTimeout(Object,40000)";; agy stop');
  ok("agy: asks before the long command", await until(() => question.isVisible(), 25), [await status(id), await screen(id)]);
  await sleep(700);
  await question.locator("li button").first().click();
  await until(async () => (await status(id)) === "working", 8);
  await sleep(3500);
  const stop = here.getByRole("button", { name: "중단", exact: true });
  ok("agy: can be stopped from the chat", await stop.isVisible(), [await status(id), await here.innerText()]);
  await stop.click();
  ok("agy: the button stops the work", await rests(8), [await status(id), await screen(id)]);
  ok("agy: the chat says so", await until(async () => (await last().innerText()).includes("중단했습니다"), 8), await last().innerText());
  await picture("agy stopped");
  await sleep(1600);

  await copyPicture(box);
  ok("agy: a pasted picture is in the message box", await until(async () => (await here.locator(".reynr-composer img").count()) === 1, 8), await here.innerText());
  const before = models().length;
  await say("agy sees a picture");
  // What it was told is logged with the number of pictures that came with it.
  ok("agy: the model gets the picture", await until(() => /pictures:[1-9].*agy sees a picture/.test(models().slice(before)), 15), [models().slice(before).slice(-400), await screen(id)]);
  ok("agy: and answers", await until(async () => /ANSWER<.*agy sees a picture>/.test(await last().innerText()), 20), await last().innerText());
  ok("agy: the chat shows the picture", await until(async () => (await last().locator("img").count()) === 1, 8), await last().innerText());
  await picture("agy picture");
  await rests(15);

  // Two more conversations, to go back from the second to the first.
  const talk = here.locator(".reynr-chat article");
  const all = async () => (await talk.allInnerTexts()).join(" / ");
  for (const words of ["agy older talk", "agy newer talk"]) {
    await sleep(1000);
    await say("/clear");
    ok(`agy: /clear starts anew (${words})`, await until(async () => (await talk.count()) === 0, 12), [await all(), await screen(id)]);
    await sleep(1500);
    await say(words);
    ok(`agy: and is answered (${words})`, await until(async () => (await all()).includes(`ANSWER<${words}>`), 20), [await all(), await screen(id)]);
    await rests(15);
  }
  await sleep(1000);
  await say("/resume");
  const older = card.locator("[data-choice]").filter({ hasText: "older talk" });
  ok("agy: /resume lists the conversations in the chat", await until(() => older.first().isVisible(), 12), [await here.innerText(), await screen(id)]);
  await sleep(1500);
  await picture("agy resume");
  await older.first().click();
  ok("agy: the chosen one is shown", await until(async () => (await all()).includes("agy older talk") && !(await all()).includes("newer talk"), 15), [await all(), await screen(id)]);
  await sleep(1500);
  await say("agy goes on");
  ok("agy: and goes on", await until(async () => /older talk[^]*ANSWER<agy goes on>/.test(await all()), 20), [await all(), await screen(id)]);
  await rests(15);
  await here.getByRole("button", { name: "터미널", exact: true }).click();
}
