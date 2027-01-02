import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

/** The choices of this chat, reached from its empty message box with an arrow key. */
export const focusChoices = (from: Element, key: string): boolean => {
  const card = from.closest("[data-chat]")?.querySelector<HTMLElement>("[data-choices]");
  const field = card?.querySelector<HTMLElement>("[data-answer]");
  (field ?? card)?.focus();
  // The same key marks the first or the last one.
  if (!field && card?.dataset.marked === "false") card.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  return Boolean(card);
};

/**
 * The keyboard for a card of choices: the arrows mark one, Enter or its number takes it, as in the
 * terminal. The card itself has the keyboard, not its buttons, which are disabled while one is taken.
 *
 * `asks` is for a question the agent came up with. It never takes the keyboard by itself and marks
 * nothing, so that an Enter meant for something else can't answer it.
 */
export function useChoiceKeys({ card, items, from, same, asks, onEnter, onSide, onPast, onLeave }: {
  card: RefObject<HTMLElement | null>;
  /** What can be marked, in the order shown, with the number shown at each. */
  items: { id: number; number: number | null }[];
  /** The one that is marked first. */
  from: number;
  /** Changes when other choices are shown. */
  same: string;
  asks: boolean;
  onEnter: (id: number) => void;
  /** The left and right arrows. */
  onSide?: (by: 1 | -1) => void;
  /** An arrow went past the first or the last one. */
  onPast?: (by: 1 | -1) => void;
  /** The card went away with the keyboard in it. */
  onLeave: () => void;
}) {
  const [marked, setMarked] = useState<number | null>(asks ? null : from);
  const [focused, setFocused] = useState(false);
  useEffect(() => setMarked(asks ? null : from), [same, asks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (asks) return;
    const chat = card.current?.closest("[data-chat]");
    const at = document.activeElement;
    // Not away from something that is being written, nor from another task beside it.
    if (at && at !== document.body && !(chat?.contains(at) && !(at instanceof HTMLTextAreaElement && at.value))) return;
    if (!card.current?.contains(at)) card.current?.focus({ preventScroll: true });
  }, [same, asks, card]);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  // The card may go while the rest stays, and a field that is disabled loses the keyboard before that.
  const inside = useRef(false);
  const shownCard = useRef(false);
  const gone = useCallback(() => {
    if (!shownCard.current || !inside.current) return;
    inside.current = false;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("[data-choices]")) leave.current();
  }, []);
  useLayoutEffect(() => {
    if (!card.current) gone();
    shownCard.current = Boolean(card.current);
  });
  useLayoutEffect(() => gone, [gone]);
  const shown = focused ? marked : null;
  useEffect(() => {
    if (shown !== null) card.current?.querySelector(`[data-choice="${shown}"]`)?.scrollIntoView({ block: "nearest" });
  }, [shown, card]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // A button or a field in the card has its own keys.
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    const at = items.findIndex((i) => i.id === marked);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    const side = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const numbered = /^[1-9]$/.test(e.key) ? items.find((i) => i.number === Number(e.key)) : undefined;
    if (step && items.length > 0) {
      const next = at < 0 ? (step > 0 ? 0 : items.length - 1) : at + step;
      if (items[next]) setMarked(items[next].id);
      else onPast?.(step);
    } else if (side && onSide) onSide(side);
    else if (e.key === "Enter" && !e.repeat && (at >= 0 || items.length === 0)) onEnter(marked ?? -1);
    else if (e.key === " " && !e.repeat && at >= 0) onEnter(items[at].id);
    else if (numbered && !e.repeat) {
      setMarked(numbered.id);
      onEnter(numbered.id);
    } else {
      // Words meant for the message box, which often end with Enter.
      if (asks && e.key.length === 1) setMarked(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  return {
    /** After a press on one, so that Enter takes that one and not the one marked before. */
    mark: (id: number) => setMarked(id),
    /** The one the keyboard would take, or null while the keyboard is elsewhere. */
    marked: shown,
    props: {
      tabIndex: 0,
      "data-choices": true,
      "data-marked": marked !== null,
      onKeyDown,
      onFocus: (e: { target: EventTarget; currentTarget: EventTarget }) => {
        inside.current = true;
        setFocused(e.target === e.currentTarget);
      },
      onBlur: (e: { relatedTarget: EventTarget | null; currentTarget: HTMLElement }) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) inside.current = false;
        setFocused(false);
      },
    },
  };
}
