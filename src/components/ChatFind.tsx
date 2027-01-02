import { useEffect, useRef, useState, type RefObject } from "react";
import { LineIcon } from "./Icons";
import { findIn } from "../lib/findText";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";

/** Older web views can't mark words without changing the page. The one it is at is then selected. */
const marks = () => (typeof Highlight === "function" && "highlights" in CSS ? CSS.highlights : null);

/** Finds words in the part of the conversation that is loaded. */
export function ChatFind({ lang, page, focused, more, loading, onLoadMore, onMove, onClose }: {
  lang: UiLanguage;
  page: RefObject<HTMLDivElement | null>;
  /** Changes when the keyboard should come here. */
  focused: number;
  /** Earlier messages are not loaded, so they are not looked through. */
  more: boolean;
  loading: boolean;
  onLoadMore: () => void;
  /** The page is about to be moved for the reader. */
  onMove: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focused]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const goTo = (range: Range | undefined) => {
    const box = page.current;
    if (!box || !range) return;
    const r = range.getBoundingClientRect();
    const p = box.getBoundingClientRect();
    if (r.top >= p.top + 60 && r.bottom <= p.bottom - 20) return;
    onMove();
    box.scrollTop += r.top - p.top - p.height / 3;
  };
  const look = (next: string) => {
    const box = page.current;
    const ranges = box ? findIn(box, next) : [];
    // The nearest one to what is being read, which most often is the last.
    const top = box?.getBoundingClientRect().top ?? 0;
    const near = ranges.findIndex((r) => r.getBoundingClientRect().bottom > top);
    const start = near < 0 ? Math.max(0, ranges.length - 1) : near;
    setFound(ranges);
    setAt(start);
    goTo(ranges[start]);
  };
  // The answer can still grow, and earlier messages can come in above.
  useEffect(() => {
    const box = page.current;
    if (!box) return;
    let timer = 0;
    const watch = new MutationObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const ranges = findIn(box, queryRef.current);
        setFound((was) => {
          setAt((n) => {
            const old = was[n];
            const same = old ? ranges.findIndex((r) => r.startContainer === old.startContainer && r.startOffset === old.startOffset) : -1;
            return same >= 0 ? same : Math.max(0, Math.min(n, ranges.length - 1));
          });
          return ranges;
        });
      }, 150);
    });
    watch.observe(box, { childList: true, characterData: true, subtree: true });
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [page]);
  useEffect(() => {
    const all = marks();
    if (all) {
      all.set("reynr-found", new Highlight(...found));
      const now = new Highlight(...found.slice(at, at + 1));
      now.priority = 1;
      all.set("reynr-found-now", now);
    }
    return () => {
      all?.delete("reynr-found");
      all?.delete("reynr-found-now");
    };
  }, [found, at]);

  const step = (by: number) => {
    if (found.length === 0) return;
    const next = (at + by + found.length) % found.length;
    setAt(next);
    goTo(found[next]);
    if (!marks()) {
      const chosen = getSelection();
      chosen?.removeAllRanges();
      chosen?.addRange(found[next]);
    }
  };
  const loadLabel = tr(lang, "앞 대화도 불러오기", "Load earlier messages too");
  return (
    <div role="search" className="reynr-popover absolute z-30 top-2 right-3 max-w-[calc(100%-24px)] flex flex-wrap items-center gap-0.5 p-1 pl-3 text-[13px]">
      <LineIcon name="search" className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          look(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey) ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        aria-label={tr(lang, "대화에서 찾기", "Find in the conversation")}
        placeholder={tr(lang, "대화에서 찾기", "Find in the conversation")}
        className="w-40 min-w-0 flex-1 px-1.5 bg-transparent text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
      />
      <span role="status" className="px-1.5 shrink-0 text-xs text-zinc-400 tabular-nums">
        {query.trim() === "" ? "" : found.length === 0 ? tr(lang, "없음", "None") : `${at + 1} / ${found.length}`}
      </span>
      <button type="button" onClick={() => step(-1)} disabled={found.length === 0} className="reynr-icon-btn" aria-label={tr(lang, "이전 결과", "Previous result")} title={tr(lang, "이전 결과 (Shift+Enter)", "Previous result (Shift+Enter)")}>
        <LineIcon name="arrowUp" />
      </button>
      <button type="button" onClick={() => step(1)} disabled={found.length === 0} className="reynr-icon-btn" aria-label={tr(lang, "다음 결과", "Next result")} title={tr(lang, "다음 결과 (Enter)", "Next result (Enter)")}>
        <LineIcon name="arrowDown" />
      </button>
      <button type="button" onClick={onClose} className="reynr-icon-btn" aria-label={tr(lang, "찾기 닫기", "Close find")} title={tr(lang, "닫기 (Esc)", "Close (Esc)")}>
        <LineIcon name="close" />
      </button>
      {more && (
        <button type="button" onClick={onLoadMore} disabled={loading} className="basis-full text-left px-1 py-1 text-xs text-zinc-400 hover:text-zinc-100">
          {loading ? tr(lang, "불러오는 중", "Loading") : loadLabel}
        </button>
      )}
    </div>
  );
}
