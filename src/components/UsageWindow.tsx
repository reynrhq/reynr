import { useEffect, useState, type ReactNode } from "react";
import { SessionKindIcon } from "./Icons";
import { AGENT_CLIS } from "../lib/clis";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import { dayName, lastMonth, money, monthName, readActivity, yearOf, type WorkDone } from "../lib/spending";
import { HIGH, providerName, untilReset, windowName, type CliUsage, type UsageLimit } from "../lib/usage";
import { useDialog } from "../lib/useDialog";
import { useUsage } from "../lib/useUsage";

const cliName = (cli: string) => AGENT_CLIS.find((c) => c.id === cli)?.name ?? cli;
const nameOf = (u: CliUsage) => (u.provider ? `${cliName(u.cli)} · ${providerName(u.provider)}` : cliName(u.cli));
const LEVELS = ["bg-zinc-800", "bg-blue-400/30", "bg-blue-400/55", "bg-blue-400/80", "bg-blue-400"];

export const amountNote = (lang: UiLanguage) =>
  tr(lang, "CLI가 계산한 예상 금액입니다. 구독으로 쓰면 실제로 내는 돈과 다릅니다.", "An estimate worked out by the CLI. With a subscription it is not what you pay.");

/** All limits, and what was done in Reynr with all CLIs together. */
export function UsageWindow({ lang, refresh, copilots, onClose }: { lang: UiLanguage; refresh: number; copilots: string[]; onClose: () => void }) {
  const overlay = useDialog(true, onClose);
  const { shown, now } = useUsage(refresh, copilots);
  const [work, setWork] = useState<WorkDone | null>(null);
  useEffect(() => {
    let here = true;
    const read = () => void readActivity().then((w) => here && setWork(w), () => here && setWork((was) => was ?? { since: 0, hours: [] }));
    read();
    const timer = setInterval(read, 15_000);
    return () => {
      here = false;
      clearInterval(timer);
    };
  }, [refresh]);

  const limits = shown.flatMap((u) => u.limits.map((l) => ({ u, l })));
  const most = limits.reduce<(typeof limits)[number] | null>((a, b) => (a && a.l.used_percent >= b.l.used_percent ? a : b), null);
  const next = limits.filter(({ l }) => l.resets_at !== null).reduce<(typeof limits)[number] | null>((a, b) => (a && a.l.resets_at! <= b.l.resets_at! ? a : b), null);
  const where = ({ u, l }: { u: CliUsage; l: UsageLimit }) => `${nameOf(u)} · ${windowName(lang, l.minutes)}`;
  const month = work && lastMonth(work, Date.now());
  const year = work && yearOf(work, Date.now());
  const none = <span className="text-zinc-500">{tr(lang, "없음", "None")}</span>;
  const age = shown.length > 0 ? Math.max(0, Math.round((now - Math.max(...shown.map((u) => u.at))) / 60)) : null;

  return (
    <div ref={overlay} className="reynr-overlay fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="usage-title" onClick={(e) => e.stopPropagation()} className="reynr-dialog w-full max-w-[760px] max-h-full overflow-y-auto px-6 py-5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="usage-title">{tr(lang, "사용량", "Usage")}</h2>
          {age !== null && (
            <span className="text-xs text-zinc-400">
              {age < 1 ? tr(lang, "방금 CLI가 알려 준 값", "Reported just now") : tr(lang, `${age}분 전에 CLI가 알려 준 값`, `Reported ${age} min ago`)}
            </span>
          )}
        </div>

        <div className="mt-3.5 grid grid-cols-3 rounded-xl border border-hairline divide-x divide-hairline">
          <Card title={tr(lang, "가장 많이 쓴 한도", "Closest to its limit")} below={most ? where(most) : ""}>
            {most ? `${Math.round(most.l.used_percent)}%` : none}
          </Card>
          <Card title={tr(lang, "다음 초기화", "Next reset")} below={next ? where(next) : ""}>
            {next ? untilReset(lang, next.l.resets_at! - now).replace(/ 뒤 초기화$|^resets in /, "") : none}
          </Card>
          <Card
            title={tr(lang, "Reynr에서 최근 30일", "In Reynr, last 30 days")}
            below={month ? tr(lang, `지시 ${month.turns.toLocaleString("ko-KR")}개`, `${month.turns.toLocaleString("en-US")} requests`) : ""}
            hint={amountNote(lang)}
          >
            {month ? money(month.usd) : ""}
          </Card>
        </div>
        {month && (month.turns > 0 || month.usd > 0) && (
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            {amountNote(lang)}
            {month.silent.length > 0 &&
              ` ${tr(lang, `금액을 알려 주지 않아 빠진 CLI: ${month.silent.map(cliName).join(", ")}.`, `Left out, as no amount was reported: ${month.silent.map(cliName).join(", ")}.`)}`}
          </p>
        )}

        <h3 className="mt-4 mb-1 text-xs text-zinc-400">{tr(lang, "구독 한도", "Subscription limits")}</h3>
        {shown.length === 0 && <p className="py-1 text-[13px] text-zinc-400">{tr(lang, "CLI가 알려 준 한도가 아직 없습니다.", "No CLI has reported a limit yet.")}</p>}
        {shown.map((u) => (
          <div key={`${u.cli}:${u.provider ?? ""}`}>
            {(u.unlimited ? [null] : u.limits).map((l, i) => (
              <div key={l?.minutes ?? "none"} className="grid grid-cols-[150px_52px_1fr_76px_140px] items-center gap-3 h-8 text-[13px]">
                <span className="flex items-center gap-2 min-w-0 text-zinc-100">
                  {i === 0 && (
                    <>
                      <SessionKindIcon command={u.cli} />
                      <span className="truncate">{nameOf(u)}</span>
                    </>
                  )}
                </span>
                {l ? <Limit lang={lang} name={nameOf(u)} limit={l} now={now} /> : <span className="col-span-4 text-zinc-400">{tr(lang, "한도 없음", "No limit")}</span>}
              </div>
            ))}
          </div>
        ))}

        <div className="mt-4 mb-2 flex items-baseline justify-between gap-3 text-xs text-zinc-400">
          <h3>{tr(lang, "Reynr에서 한 일", "Work in Reynr")}</h3>
          {work && <span>{work.since > 0 ? tr(lang, `${dayName(lang, work.since)}부터 기록`, `Counted since ${dayName(lang, work.since)}`) : tr(lang, "다음 지시부터 기록합니다", "Counted from your next request on")}</span>}
        </div>
        {/* As large before it is read, so that the window does not jump. */}
        <div data-year className="grid gap-[3px]" style={{ gridTemplateColumns: "repeat(53, minmax(0, 1fr))" }}>
          {(year?.months ?? []).map(({ week, month: m }) => (
            <span key={week} className="row-start-1 h-4 text-[11px] text-zinc-500 whitespace-nowrap w-0" style={{ gridColumnStart: week + 1 }}>
              {monthName(lang, m)}
            </span>
          ))}
          <span className="row-start-1 h-4" style={{ gridColumnStart: 53 }} />
          {(year?.weeks ?? Array.from({ length: 53 }, () => [])).map((days, week) => (
            <div key={week} className="row-start-2 grid gap-[3px] content-start" style={{ gridColumnStart: week + 1 }}>
              {days.map((d) => (
                <span
                  key={d.day}
                  data-level={d.level}
                  className={`block aspect-square rounded-[2.5px] ${LEVELS[d.level]}`}
                  title={`${dayName(lang, d.day)}\n${tr(lang, `지시 ${d.turns}개`, `${d.turns} request${d.turns === 1 ? "" : "s"}`)}${d.usd > 0 ? ` · ${money(d.usd)}` : ""}`}
                />
              ))}
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onClose} className="reynr-btn">{tr(lang, "닫기", "Close")}</button>
        </div>
      </div>
    </div>
  );
}

function Card({ title, below, hint, children }: { title: string; below: string; hint?: string; children: ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3" title={hint}>
      <p className="truncate text-xs text-zinc-400">{title}</p>
      <p className="mt-0.5 h-7 truncate text-[21px] leading-7 font-semibold text-zinc-50 tabular-nums">{children}</p>
      <p className="mt-0.5 h-4 truncate text-xs text-zinc-400">{below}</p>
    </div>
  );
}

function Limit({ lang, name, limit, now }: { lang: UiLanguage; name: string; limit: UsageLimit; now: number }) {
  const used = Math.round(limit.used_percent);
  const high = limit.used_percent >= HIGH;
  const length = windowName(lang, limit.minutes);
  return (
    <>
      <span className="text-zinc-400">{length}</span>
      <span role="meter" aria-label={`${name} ${length}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} className="h-1.5 rounded-full bg-zinc-700 overflow-hidden">
        <span className={`block h-full rounded-full ${high ? "bg-amber-400" : "bg-blue-400"}`} style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
      </span>
      <span className={`text-right tabular-nums ${high ? "text-amber-300" : "text-zinc-100"}`}>{used}% {tr(lang, "사용", "used")}</span>
      <span className="truncate text-right text-xs text-zinc-400">{limit.resets_at ? untilReset(lang, limit.resets_at - now) : ""}</span>
    </>
  );
}
