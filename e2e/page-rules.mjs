/** What must hold on every page, whatever is tested there. Runs all the time and notes what stays wrong for a while. */
export function keepRules() {
  if (window !== top) return;
  const broken = (window.__rules = []);
  const since = new Map();
  let arrows = false;
  // The arrows move the grey line alone. A press or another list brings both together again.
  addEventListener("keydown", (e) => (arrows ||= e.key.startsWith("Arrow")), true);
  addEventListener("pointerdown", () => (arrows = false), true);
  const check = (rule, wrong) => {
    if (!wrong) return since.delete(rule);
    if (!since.has(rule)) since.set(rule, Date.now());
    if (Date.now() - since.get(rule) > 1200 && !broken.some((b) => b.startsWith(rule))) broken.push(`${rule}: ${wrong}`);
  };
  const seen = (e) => e.getClientRects().length > 0;
  setInterval(() => {
    const cards = [...document.querySelectorAll("[data-list-card]:not([data-model-menu])")].filter(seen);
    const two = cards.map((c) => [c.querySelector('[data-choice][aria-pressed="true"]'), c.querySelector("[data-choice].bg-zinc-700")]).find(([tick, grey]) => tick && grey && tick !== grey);
    check("what Enter takes is what is marked", !arrows && two && two.map((b) => b.innerText.replace(/\s+/g, " ")).join(" / "));
    // In a narrow pane the words that say what to write there can take two lines.
    const high = [...document.querySelectorAll(".reynr-composer textarea")].filter(seen).find((b) => b.value === "" && !b.disabled && b.clientWidth > 250 && b.offsetHeight > parseFloat(getComputedStyle(b).lineHeight) * 1.9);
    check("an empty message box is one line high", high && `${high.offsetHeight}px, ${high.placeholder.slice(0, 40)}`);
  }, 200);
}
