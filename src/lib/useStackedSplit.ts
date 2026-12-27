import { useEffect, useRef, type RefObject } from "react";

/**
 * Side by side needs room, so in a narrow window a split to the right is drawn below instead. That is
 * said once for each split, or it looks as if the wrong one had been chosen. `key` names the split and
 * is null while there is none to the right.
 */
export function useStackedSplit(area: RefObject<HTMLElement | null>, key: string | null, onStacked: () => void) {
  const told = useRef(new Set<string>());
  const tell = useRef(onStacked);
  tell.current = onStacked;
  useEffect(() => {
    const el = area.current;
    if (!el || key === null) return;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === 0 || told.current.has(key) || getComputedStyle(el).flexDirection !== "column") return;
      told.current.add(key);
      tell.current();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [area, key]);
  /** The next split of this project is a new one. */
  return (project: string) => void told.current.delete(project);
}
