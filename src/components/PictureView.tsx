import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LineIcon } from "./Icons";
import { tr } from "../lib/i18n";
import { stepZoom } from "../lib/pictures";
import type { UiLanguage } from "../lib/settings";
import { readPicture, savePictureAs } from "../lib/tauri";
import { useDialog } from "../lib/useDialog";

const EDGE = 48;

/** A picture of the chat in its full size. Turning it changes only what is seen, not the file. */
export function PictureView({ lang, path, onClose }: { lang: UiLanguage; path: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  /** Null fits it into the window. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [turned, setTurned] = useState(0);
  const area = useRef<HTMLDivElement>(null);
  const overlay = useDialog(true, onClose);

  useEffect(() => {
    let here = true;
    readPicture(path).then(
      (found) => here && setUrl(found),
      (e) => here && setSaid({ text: String(e), failed: true })
    );
    return () => void (here = false);
  }, [path]);

  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    // Without its scrollbars, which would come and go.
    const measure = () => setRoom({ width: box.offsetWidth - EDGE, height: box.offsetHeight - EDGE });
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(box);
    return () => watcher.disconnect();
  }, []);

  const across = turned % 180 !== 0;
  const width = natural ? (across ? natural.height : natural.width) : 0;
  const height = natural ? (across ? natural.width : natural.height) : 0;
  const fits = natural ? Math.max(0.01, Math.min(1, room.width / width, room.height / height)) : 1;
  const scale = zoom ?? fits;
  const scaleNow = useRef(scale);
  scaleNow.current = scale;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") setZoom(stepZoom(scaleNow.current, 1));
      else if (e.key === "-") setZoom(stepZoom(scaleNow.current, -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // What is in the middle stays there when the size changes.
  const middle = useRef({ x: 0.5, y: 0.5 });
  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    box.scrollLeft = middle.current.x * box.scrollWidth - box.clientWidth / 2;
    box.scrollTop = middle.current.y * box.scrollHeight - box.clientHeight / 2;
  }, [scale, turned]);

  const save = async () => {
    setSaid(null);
    try {
      if (await savePictureAs(lang, path)) setSaid({ text: tr(lang, "저장했습니다", "Saved") });
    } catch (e) {
      setSaid({ text: String(e), failed: true });
    }
  };

  const button = (label: string, inside: ReactNode, onClick: () => void, off = false) => (
    <button type="button" aria-label={label} title={label} disabled={off || !natural} onClick={onClick} className="reynr-icon-btn text-base disabled:opacity-40">
      {inside}
    </button>
  );
  return createPortal(
    <div ref={overlay} className="reynr-overlay fixed inset-0 z-50 p-6 flex" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={tr(lang, "그림 크게 보기", "Large picture")} onClick={(e) => e.stopPropagation()} className="reynr-dialog flex-1 min-w-0 flex flex-col">
        <header className="shrink-0 px-3 py-2 flex items-center justify-end gap-1">
          <p role="status" className={`flex-1 min-w-0 truncate px-1 text-xs ${said?.failed ? "text-amber-300" : "text-zinc-400"}`} title={said?.text}>
            {said?.text}
          </p>
          {button(tr(lang, "작게 (-)", "Smaller (-)"), "−", () => setZoom(stepZoom(scale, -1)), stepZoom(scale, -1) === scale)}
          <span className="w-12 text-center text-xs text-zinc-400">{natural ? `${Math.round(scale * 100)}%` : ""}</span>
          {button(tr(lang, "크게 (+)", "Larger (+)"), "+", () => setZoom(stepZoom(scale, 1)), stepZoom(scale, 1) === scale)}
          {button(tr(lang, "창에 맞추기", "Fit to window"), <LineIcon name="expand" />, () => setZoom(null), zoom === null)}
          {button(tr(lang, "오른쪽으로 돌리기", "Turn right"), <LineIcon name="refresh" />, () => {
            middle.current = { x: 0.5, y: 0.5 };
            setTurned((turned + 90) % 360);
          })}
          {button(tr(lang, "원본 저장", "Save original"), <LineIcon name="download" />, () => void save())}
          <button type="button" autoFocus onClick={onClose} aria-label={tr(lang, "닫기", "Close")} title={tr(lang, "닫기 (Esc)", "Close (Esc)")} className="reynr-icon-btn">
            <LineIcon name="close" />
          </button>
        </header>
        <div
          ref={area}
          onScroll={(e) => {
            const box = e.currentTarget;
            middle.current = { x: (box.scrollLeft + box.clientWidth / 2) / box.scrollWidth, y: (box.scrollTop + box.clientHeight / 2) / box.scrollHeight };
          }}
          className="flex-1 min-h-0 overflow-auto flex"
        >
          {url && (
            <div className="m-auto shrink-0 relative" style={{ width: width * scale, height: height * scale }}>
              <img
                src={url}
                alt={tr(lang, "그림", "Picture")}
                draggable={false}
                onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
                className="absolute left-1/2 top-1/2 max-w-none"
                style={{ width: (natural?.width ?? 0) * scale, height: (natural?.height ?? 0) * scale, transform: `translate(-50%, -50%) rotate(${turned}deg)` }}
              />
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
