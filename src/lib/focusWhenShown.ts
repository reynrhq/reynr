/** Puts the cursor into a field that is about to be drawn. Gives up after a second. */
export function focusWhenShown(selector: string): void {
  const until = Date.now() + 1000;
  const look = () => {
    const field = document.querySelector<HTMLElement>(selector);
    if (field) field.focus();
    else if (Date.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
