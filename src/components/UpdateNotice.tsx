import { useState } from "react";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { saveJson } from "../lib/storage";
import { openExternalUrl } from "../lib/tauri";
import type { UpdateInfo } from "../lib/update";

const KEY = "reynr.updateNoticed.v1";

const noticed = (): string | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};

/** Says once for each version that it is out. The button at the top stays. */
export function UpdateNotice({ lang, info, onUpdate }: { lang: UiLanguage; info: UpdateInfo; onUpdate: () => void }) {
  const [seen, setSeen] = useState(noticed);
  if (seen === info.version) return null;
  const close = () => {
    saveJson(KEY, info.version);
    setSeen(info.version);
  };
  return (
    <section aria-label={tr(lang, "새 버전", "New version")} data-update-notice className="shrink-0 mx-2 mb-1.5 p-3 rounded-xl border border-zinc-800 bg-zinc-900">
      <h2 className="text-[13px] font-medium text-zinc-100">{tr(lang, `새 버전 v${info.version}이 나왔습니다`, `Version ${info.version} is out`)}</h2>
      <button type="button" onClick={() => void openExternalUrl(info.url)} className="mt-1 text-xs text-blue-300 hover:text-blue-200 transition">
        {tr(lang, "바뀐 점 보기", "What's new")}
      </button>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => {
            close();
            onUpdate();
          }}
          className="reynr-btn-primary reynr-btn-small"
        >
          {tr(lang, "업데이트", "Update")}
        </button>
        <button type="button" onClick={close} className="reynr-btn reynr-btn-small">
          {tr(lang, "나중에", "Later")}
        </button>
      </div>
    </section>
  );
}
