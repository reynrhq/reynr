import { tr } from "../lib/i18n";
import type { Project } from "../lib/projects";
import type { UiLanguage } from "../lib/settings";

/** Shown in a project whose folder was moved, renamed or deleted. No task starts until it was found. */
export function FolderMissing({ lang, project, onFind, onRemove }: { lang: UiLanguage; project: Project; onFind: () => void; onRemove: () => void }) {
  return (
    <div role="alert" data-folder-missing className="shrink-0 px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-[13px] text-amber-300">{tr(lang, "프로젝트 폴더를 찾을 수 없습니다", "The project folder is missing")}</p>
        <p className="mt-0.5 text-xs text-zinc-400 break-all">
          {tr(lang, `옮겼거나 이름을 바꿨다면 지금 위치를 골라 주세요. 예전 위치: ${project.path}`, `If it was moved or renamed, choose where it is now. It was at ${project.path}`)}
        </p>
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={onRemove} className="reynr-btn reynr-btn-small">
          {tr(lang, "목록에서 빼기", "Remove from list")}
        </button>
        <button type="button" onClick={onFind} className="reynr-btn-primary reynr-btn-small">
          {tr(lang, "폴더 다시 찾기…", "Find the folder…")}
        </button>
      </div>
    </div>
  );
}
