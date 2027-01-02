/** Finds words in what is drawn, also where a part of them is bold or a link, without changing the page. */

const BLOCK = "p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote, article";
/** Buttons only act on the conversation, so their words are not part of it. */
const SKIPPED = "button, [aria-hidden=true], [data-no-find], textarea, svg";

export function findIn(page: HTMLElement, query: string): Range[] {
  const wanted = query.toLowerCase();
  if (!wanted.trim()) return [];
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT, (n) =>
    n.parentElement?.closest(SKIPPED) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  );
  const nodes: { node: Text; from: number }[] = [];
  let text = "";
  let block: Element | null = null;
  while (walk.nextNode()) {
    const node = walk.currentNode as Text;
    const own = node.parentElement!.closest(BLOCK);
    // Words of two paragraphs are not one.
    if (own !== block) text += "\n";
    block = own;
    nodes.push({ node, from: text.length });
    const lower = node.data.toLowerCase();
    // A few letters get longer, and the places would no longer fit.
    text += lower.length === node.data.length ? lower : node.data;
  }
  const at = (place: number, end: boolean) => {
    let low = 0;
    for (let high = nodes.length - 1; low < high; ) {
      const middle = (low + high + 1) >> 1;
      if (end ? nodes[middle].from < place : nodes[middle].from <= place) low = middle;
      else high = middle - 1;
    }
    return [nodes[low].node, place - nodes[low].from] as const;
  };
  const found: Range[] = [];
  for (let i = text.indexOf(wanted); i >= 0 && found.length < 2000; i = text.indexOf(wanted, i + wanted.length)) {
    const range = document.createRange();
    range.setStart(...at(i, false));
    range.setEnd(...at(i + wanted.length, true));
    found.push(range);
  }
  return found;
}
