import { useRef, useState } from "react";
import { cloneAddress, cloneName } from "../lib/cloneAddress";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { cloneRepository, pickCloneFolder, stopClone, type CloneProgress } from "../lib/tauri";
import { useDialog } from "../lib/useDialog";

/** Gets a repository from GitHub or another host and lists it as a project. */
export function CloneDialog({
  lang,
  into: firstInto,
  onDone,
  onClose,
}: {
  lang: UiLanguage;
  /** The folder it goes into unless the user picks another. */
  into: string;
  onDone: (path: string) => void;
  onClose: () => void;
}) {
  const [pasted, setPasted] = useState("");
  const [into, setInto] = useState(firstInto);
  /** Null as long as the name follows the address. */
  const [ownName, setOwnName] = useState<string | null>(null);
  const [progress, setProgress] = useState<CloneProgress | "starting" | "stopping" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const address = cloneAddress(pasted);
  const name = ownName ?? (address ? cloneName(address) : "");
  const busy = progress !== null;
  const ready = !busy && address !== null && name.trim() !== "" && into !== "";
  const overlay = useDialog(true, () => !busy && onClose());
  const stoppedRef = useRef(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const title = tr(lang, "GitHub에서 받기", "Get from GitHub");

  const start = async () => {
    if (!ready) return;
    setError(null);
    stoppedRef.current = false;
    setProgress("starting");
    try {
      const path = await cloneRepository(address, into, name.trim(), (p) => setProgress((was) => (was === "stopping" ? was : p)));
      doneRef.current(path);
      return;
    } catch (err) {
      // Nothing to explain when the user stopped it.
      if (!stoppedRef.current) setError(String(err));
    }
    setProgress(null);
  };
  const stop = () => {
    stoppedRef.current = true;
    setProgress("stopping");
    void stopClone();
  };

  const field = "w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-[13px] text-zinc-200 disabled:opacity-60";
  const label = "block text-xs text-zinc-400 mb-1.5";
  return (
    <div ref={overlay} className="reynr-overlay fixed inset-0 z-50 flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
        className="reynr-dialog w-full max-w-md p-5 space-y-4"
      >
        <h2>{title}</h2>
        <div>
          <label className={label} htmlFor="clone-address">{tr(lang, "저장소 주소", "Repository address")}</label>
          <input
            id="clone-address"
            autoFocus
            value={pasted}
            disabled={busy}
            onChange={(e) => {
              setPasted(e.target.value);
              setError(null);
            }}
            placeholder="https://github.com/owner/name"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className={`${field} font-mono`}
          />
          {pasted.trim() !== "" && !address && (
            <p className="mt-1.5 text-xs text-amber-300">{tr(lang, "저장소 주소가 아닙니다. GitHub 페이지의 주소를 그대로 붙여넣어도 됩니다.", "This is not the address of a repository. You can paste the address of its GitHub page.")}</p>
          )}
        </div>
        <div>
          <span className={label}>{tr(lang, "받을 위치", "Where to put it")}</span>
          <div className="flex items-center gap-2">
            <span className="flex-1 min-w-0 truncate font-mono text-xs text-zinc-300" title={into} data-clone-into>{into}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void pickCloneFolder(lang).then((picked) => picked && (setInto(picked), setError(null)))}
              className="reynr-btn shrink-0"
            >
              {tr(lang, "바꾸기", "Change")}
            </button>
          </div>
        </div>
        <div>
          <label className={label} htmlFor="clone-name">{tr(lang, "폴더 이름", "Folder name")}</label>
          <input
            id="clone-name"
            value={name}
            disabled={busy}
            onChange={(e) => {
              setOwnName(e.target.value);
              setError(null);
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className={field}
          />
        </div>
        <p className="text-xs text-zinc-500 leading-relaxed">
          {tr(
            lang,
            "이 컴퓨터의 Git에 있는 로그인을 그대로 씁니다. 받은 코드를 실행하지 않습니다.",
            "Uses the login that Git on this computer already has. Nothing that comes is run."
          )}
        </p>
        {error && (
          <p role="alert" className="text-xs text-rose-300 leading-relaxed break-words whitespace-pre-wrap">{error}</p>
        )}
        <div className="flex items-center justify-end gap-2">
          {busy && (
            <span role="status" className="mr-auto text-xs text-zinc-400 tabular-nums">
              {progress === "starting"
                ? tr(lang, "연결하는 중", "Connecting")
                : progress === "stopping"
                  ? tr(lang, "멈추는 중", "Stopping")
                  : progress.phase === "receiving"
                    ? tr(lang, `받는 중 ${progress.percent}%`, `Receiving ${progress.percent}%`)
                    : tr(lang, `정리하는 중 ${progress.percent}%`, `Finishing ${progress.percent}%`)}
            </span>
          )}
          <button type="button" disabled={progress === "stopping"} onClick={busy ? stop : onClose} className="reynr-btn">
            {tr(lang, "취소", "Cancel")}
          </button>
          <button type="submit" disabled={!ready} className="reynr-btn-primary">
            {tr(lang, "받기", "Get")}
          </button>
        </div>
      </form>
    </div>
  );
}
