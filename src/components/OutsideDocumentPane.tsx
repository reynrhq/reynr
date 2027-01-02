import { useEffect, useMemo, useState } from "react";
import { Markdown, type NamedPlaces } from "./Markdown";
import type { FileTab } from "../lib/fileTabs";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { readOutsideDocument } from "../lib/tauri";

const CHECK_INTERVAL_MS = 3000;

/** A document that is not in the project, such as a report an agent wrote elsewhere. It is only shown. */
export function OutsideDocumentPane({
  lang,
  tab,
  visible,
  onOpen,
}: {
  lang: UiLanguage;
  tab: FileTab;
  visible: boolean;
  onOpen: (path: string) => void;
}) {
  const { path } = tab;
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    let stale = false;
    const load = async () => {
      if (document.hidden) return;
      try {
        const now = await readOutsideDocument(path);
        if (stale) return;
        setText(now.content);
        setTruncated(now.truncated);
        setError(null);
      } catch (err) {
        if (!stale) setError(String(err));
      }
    };
    void load();
    const timer = setInterval(() => void load(), CHECK_INTERVAL_MS);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [visible, path]);

  // Its links start from its own folder, and what they lead to is outside the project as well.
  const places = useMemo<NamedPlaces>(
    () => ({ dir: path.slice(0, path.lastIndexOf("/")) || "/", outside: true, open: (to) => onOpen(to) }),
    [path, onOpen]
  );
  const page = useMemo(() => text !== null && <Markdown text={text} lang={lang} places={places} />, [text, lang, places]);

  return (
    <div
      className={`absolute inset-0 flex flex-col bg-zinc-950 ${visible ? "" : "invisible pointer-events-none"}`}
      inert={!visible}
      data-outside-document
    >
      <div className="h-10 shrink-0 px-3.5 bg-zinc-900 flex items-center justify-between gap-3 text-xs">
        <span className="font-mono text-[11px] text-zinc-400 truncate" title={path}>
          {path}
        </span>
        <span className="shrink-0 text-zinc-500">{tr(lang, "프로젝트 밖의 파일 (읽기 전용)", "Outside the project (read-only)")}</span>
      </div>
      {truncated && (
        <div className="px-3.5 py-1.5 border-b border-hairline text-xs text-zinc-400 shrink-0">
          {tr(lang, "파일이 커서 앞부분만 보여 줍니다.", "This file is large, so only its beginning is shown.")}
        </div>
      )}
      {error ? (
        <div role="alert" className="flex-1 flex items-center justify-center text-xs text-zinc-400">{error}</div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto" tabIndex={0}>
          <div className="max-w-3xl mx-auto px-6 py-6">{page}</div>
        </div>
      )}
    </div>
  );
}
