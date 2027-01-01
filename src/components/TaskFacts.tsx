import { useEffect, useState } from "react";
import { LineIcon } from "./Icons";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { money, ompPercent, readMeter, type Meter } from "../lib/spending";
import { getGitStatus } from "../lib/tauri";
import { screenLines, type ReplyCli } from "../lib/terminalText";
import { amountNote } from "./UsageWindow";

const EVERY_MS = 5000;
/** The CLI writes its figures a moment after it says that it is done. */
const SETTLE_MS = 2000;

export interface FolderState {
  branch: string | null;
  changed: number;
}

/** The pane that is written in is kept current. The others are read when something happens there. */
function useEvery(run: () => void, on: boolean, front: boolean, deps: unknown[]) {
  useEffect(() => {
    if (!on) return;
    run();
    const look = () => document.hasFocus() && run();
    const soon = setTimeout(run, SETTLE_MS);
    const timer = front ? setInterval(look, EVERY_MS) : undefined;
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [on, front, ...deps]);
}

const CHIP = "inline-flex items-center gap-1 px-1 text-xs text-zinc-400 whitespace-nowrap";

/** Where the task works: its folder, its branch and how many files are changed there. */
export function TaskPlace({ lang, cwd, project, known, status, front }: {
  lang: UiLanguage;
  cwd: string;
  project: string | null;
  /** What the window has read about this folder anyway. */
  known: FolderState | null;
  status: string;
  front: boolean;
}) {
  const [read, setRead] = useState<FolderState | null>(null);
  useEvery(
    () => void getGitStatus(cwd).then((s) => setRead({ branch: s.is_repo ? s.branch : null, changed: s.files.length }), () => {}),
    known === null,
    front,
    [cwd, status]
  );
  const { branch, changed } = known ?? read ?? { branch: null, changed: 0 };
  if (!project && !branch) return null;
  const changes = tr(lang, `바뀐 파일 ${changed}개`, `${changed} changed file${changed === 1 ? "" : "s"}`);
  const title = [cwd, branch && tr(lang, `브랜치: ${branch}`, `Branch: ${branch}`), branch && changes].filter(Boolean).join("\n");
  return (
    <span data-place title={title} className="min-w-0 flex items-center @max-[440px]:hidden">
      <span className="mx-1 h-3.5 w-px shrink-0 bg-zinc-700" />
      {project && (
        <span className={`${CHIP} max-w-36 shrink-0 @max-[620px]:hidden`}>
          <LineIcon name="folder" className="w-3 h-3 shrink-0" />
          <span className="truncate">{project}</span>
        </span>
      )}
      {branch && (
        <span className={`${CHIP} min-w-0`}>
          <LineIcon name="branch" className="w-3 h-3 shrink-0" />
          <span className="truncate">{branch}</span>
          {changed > 0 && <span className="text-amber-300 tabular-nums" aria-label={changes}>+{changed}</span>}
        </span>
      )}
    </span>
  );
}

/** How full the conversation is and what it has cost. Only what the CLI itself says. */
export function TaskMeter({ lang, sessionId, cli, cwd, conversation, status, front }: {
  lang: UiLanguage;
  sessionId: string;
  cli: ReplyCli;
  cwd: string;
  conversation: string | null;
  status: string;
  front: boolean;
}) {
  const [meter, setMeter] = useState<Meter>({ percent: null, usd: null });
  useEffect(() => setMeter({ percent: null, usd: null }), [conversation]);
  useEvery(
    () =>
      void readMeter(sessionId, cli, cwd, conversation).then(
        (m) => setMeter((was) => ({ ...m, percent: cli === "omp" ? (ompPercent(screenLines(sessionId)) ?? was.percent) : m.percent })),
        () => {}
      ),
    true,
    front,
    [sessionId, cli, cwd, conversation, status]
  );
  const percent = meter.percent === null ? null : Math.round(meter.percent);
  const usd = meter.usd !== null && meter.usd > 0 ? money(meter.usd) : null;
  if (percent === null && usd === null) return null;
  const full = percent === null ? null : tr(lang, `대화가 ${percent}% 찼습니다`, `The conversation is ${percent}% full`);
  const cost = usd && `${tr(lang, `이 대화의 금액: ${usd}`, `Cost of this conversation: ${usd}`)}\n${amountNote(lang)}`;
  return (
    <span data-meter title={[full, cost].filter(Boolean).join("\n")} className="flex shrink-0 items-center">
      {percent !== null && (
        <span className={CHIP} role="meter" aria-label={tr(lang, "대화가 찬 정도", "How full the conversation is")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 -rotate-90" fill="none" strokeWidth="2.2" aria-hidden>
            <circle cx="8" cy="8" r="6" className="stroke-zinc-700" />
            {percent > 0 && <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${percent} 100`} className={percent >= 80 ? "stroke-amber-400" : "stroke-blue-400"} />}
          </svg>
          <span className={`tabular-nums ${percent >= 80 ? "text-amber-300" : ""}`}>{percent}%</span>
        </span>
      )}
      {usd && <span className={`${CHIP} tabular-nums ${percent === null ? "" : "@max-[520px]:hidden"}`}>{usd}</span>}
    </span>
  );
}
