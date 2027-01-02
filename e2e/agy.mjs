/**
 * Antigravity CLI in the chat: its question before a command, the slash list, stopping and a picture.
 * It has to ask before it runs something (`toolPermission: "request-review"`).
 *
 * `edit`: a command that adds words to a file of the project. `exists`: whether the project has a file.
 * `copyPicture`: puts a picture into the message box, as pasting does.
 */
export async function agyChat({ id, pane, status, screen, models, ok, until, sleep, edit, exists, copyPicture, picture = async () => {} }) {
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

  await sleep(1000);
  await box.fill("/mod");
  const list = here.getByRole("listbox", { name: "명령" });
  const model = list.getByRole("option").filter({ hasText: /^\s*\/model/ });
  ok("agy: the slash list shows its commands", await until(() => model.first().isVisible(), 12), [await here.innerText(), await screen(id)]);
  await picture("agy slash list");
  await box.fill("");
  ok("agy: and goes away", await until(async () => (await list.count()) === 0, 5), await here.innerText());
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
  await here.getByRole("button", { name: "터미널", exact: true }).click();
}
