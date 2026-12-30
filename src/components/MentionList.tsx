import { useEffect, useRef } from "react";
import { LineIcon } from "./Icons";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import type { FileEntry } from "../lib/tauri";

/** Files of the project whose name fits what was written after the @. */
export function MentionList({ lang, files, query, picked, onPick }: { lang: UiLanguage; files: FileEntry[]; query: string; picked: number; onPick: (file: FileEntry) => void }) {
  const listRef = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    listRef.current?.children[picked]?.scrollIntoView({ block: "nearest" });
  }, [picked]);
  const written = query.split("/").pop() ?? "";
  return (
    <div className="reynr-popover @container absolute z-20 bottom-full inset-x-0 mb-2 flex flex-col">
      {files.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-zinc-400">{tr(lang, "이름이 맞는 파일이 없습니다", "No file has that name")}</p>
      ) : (
        <ul ref={listRef} role="listbox" aria-label={tr(lang, "파일", "Files")} className="max-h-[min(38vh,304px)] overflow-y-auto p-1.5">
          {files.map((file, i) => {
            const at = written ? file.name.toLowerCase().indexOf(written.toLowerCase()) : -1;
            const folder = file.rel_path.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
            return (
              <li
                key={file.rel_path}
                role="option"
                aria-selected={i === picked}
                // Keeps the cursor in the box.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPick(file)}
                title={file.rel_path}
                className={`min-h-9 px-2.5 rounded-lg flex items-center gap-2.5 cursor-default ${i === picked ? "bg-zinc-800" : "hover:bg-zinc-800/60"}`}
              >
                <LineIcon name={file.is_dir ? "folder" : "file"} className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                <span className="min-w-0 max-w-[60%] truncate text-[13px] text-zinc-300">
                  {at < 0 ? file.name : <>{file.name.slice(0, at)}<b className="font-semibold text-zinc-100">{file.name.slice(at, at + written.length)}</b>{file.name.slice(at + written.length)}</>}
                </span>
                <span className="min-w-0 truncate text-xs text-zinc-400">{folder}</span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="px-4 py-2 border-t border-hairline flex items-center gap-4 whitespace-nowrap text-xs text-zinc-500">
        {files.length > 0 && <span className="@max-[420px]:hidden">{tr(lang, "↑↓ 고르기", "↑↓ choose")}</span>}
        {files.length > 0 && <span>{tr(lang, "Enter 넣기", "Enter adds it")}</span>}
        <span>{tr(lang, "Esc 닫기", "Esc closes")}</span>
      </p>
    </div>
  );
}
