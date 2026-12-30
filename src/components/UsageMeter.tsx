import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "./ConfirmDialog";
import { SessionKindIcon } from "./Icons";
import { AGENT_CLIS } from "../lib/clis";
import { tr } from "../lib/i18n";
import type { UiLanguage } from "../lib/settings";
import {
  copilotUsageAsked,
  currentUsage,
  providerName,
  readCopilotUsage,
  readUsage,
  showCopilotUsage,
  untilReset,
  windowName,
  type CliUsage,
} from "../lib/usage";

const REFRESH_MS = 15_000;
/** Claude Code reports a moment after it has answered. */
const SETTLE_MS = 2_000;
const HIGH = 80;

/** How much of each subscription is used, as the CLIs last reported it. */
export function UsageMeter({ lang, refresh, copilots }: { lang: UiLanguage; refresh: number; copilots: string[] }) {
  const isKo = lang === "ko";
  const copilotsRef = useRef(copilots);
  copilotsRef.current = copilots;
  const [asks, setAsks] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(copilotUsageAsked);
  const [usage, setUsage] = useState<CliUsage[]>([]);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (document.hidden) return;
      void readUsage()
        .then((next) => {
          if (cancelled) return;
          const time = Date.now() / 1000;
          const copilot = readCopilotUsage(copilotsRef.current, time);
          setUsage(copilot ? [...next, copilot] : next);
          setNow(time);
        })
        .catch(() => {});
    };
    load();
    const settled = setTimeout(load, SETTLE_MS);
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearTimeout(settled);
      clearInterval(timer);
    };
  }, [refresh]);

  const shown = currentUsage(usage, now);
  const missing = copilots.length > 0 && !shown.some((u) => u.cli === "copilot");
  const offers = missing && !asked;
  if (shown.length === 0 && !missing) return null;
  const several = shown.filter((u) => u.cli === "omp").length > 1;
  return (
    <div className="px-3 py-2 space-y-1.5 shrink-0" aria-label={isKo ? "구독 사용량" : "Subscription usage"}>
      {shown.map((u) => {
        const cli = AGENT_CLIS.find((c) => c.id === u.cli)?.name ?? u.cli;
        const provider = u.provider ? providerName(u.provider) : null;
        const name = provider ? `${cli} · ${provider}` : cli;
        const age = Math.round((now - u.at) / 60);
        const details = u.limits.map((l) => {
          const reset = l.resets_at ? ` · ${untilReset(lang, l.resets_at - now)}` : "";
          return `${windowName(lang, l.minutes)}: ${Math.round(l.used_percent)}% ${isKo ? "사용" : "used"}${reset}`;
        });
        const seen =
          age < 1 ? (isKo ? "방금 확인" : "Just now") : isKo ? `${age}분 전에 CLI가 알려 준 값` : `Reported ${age} min ago`;
        return (
          <div key={`${u.cli}:${u.provider ?? ""}`} className="flex items-center gap-2 text-[11px]" title={[name, ...details, seen].join("\n")}>
            <SessionKindIcon command={u.cli} />
            {several && provider && <span className="w-11 shrink-0 truncate text-zinc-400">{provider}</span>}
            {u.unlimited && <span className="text-zinc-400">{tr(lang, "한도 없음", "No limit")}</span>}
            {u.limits.map((l) => {
              const high = l.used_percent >= HIGH;
              return (
                <span key={l.minutes} className="flex-1 min-w-0 flex items-center gap-1.5">
                  <span className="text-zinc-500 shrink-0">{windowName(lang, l.minutes)}</span>
                  <span
                    role="meter"
                    aria-label={`${name} ${windowName(lang, l.minutes)}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(l.used_percent)}
                    className="flex-1 min-w-3 h-[3px] rounded-full bg-zinc-700 overflow-hidden"
                  >
                    <span
                      className={`block h-full rounded-full ${high ? "bg-amber-400" : "bg-zinc-400"}`}
                      style={{ width: `${Math.min(100, Math.max(0, l.used_percent))}%` }}
                    />
                  </span>
                  <span className={`shrink-0 tabular-nums ${high ? "text-amber-300" : "text-zinc-400"}`}>
                    {Math.round(l.used_percent)}%
                  </span>
                </span>
              );
            })}
          </div>
        );
      })}
      {offers && (
        <button type="button" onClick={() => setAsks(true)} className="flex items-center gap-2 text-[11px] text-zinc-400 hover:text-zinc-200">
          <SessionKindIcon command="copilot" />
          {tr(lang, "Copilot 사용량 켜기", "Show Copilot usage")}
        </button>
      )}
      {missing && asked && (
        <p
          className="flex items-center gap-2 text-[11px] text-zinc-400"
          title={tr(lang, "켠 뒤에 새로 시작한 Copilot이 화면에 사용량을 쓰면 보입니다. 직접 등록한 모델을 쓰면 Copilot이 쓰지 않습니다.", "It appears once a Copilot task started after this was turned on writes it on its screen. With a model of your own, Copilot writes none.")}
        >
          <SessionKindIcon command="copilot" />
          {tr(lang, "새 Copilot 작업부터 보입니다", "Shown from the next Copilot task")}
        </p>
      )}
      {error && <p role="alert" className="text-xs text-rose-300 break-words">{error}</p>}
      {asks && (
        <ConfirmDialog
          lang={lang}
          ask={{
            title: tr(lang, "Copilot 사용량을 켤까요?", "Show Copilot usage?"),
            body: tr(
              lang,
              "Copilot은 사용량을 자기 화면에만 보여 줍니다. Copilot의 설정 footer.showQuota를 켜면 그 값을 여기에도 보여 줍니다. 새로 시작한 Copilot부터 적용되고, Copilot의 /statusline에서 다시 끌 수 있습니다.",
              "Copilot shows its usage only on its own screen. This turns on its setting footer.showQuota, and the figure appears here too. It applies to Copilot tasks you start from now on. You can turn it off with /statusline in Copilot."
            ),
            action: tr(lang, "켜기", "Turn on"),
            onConfirm: () => {
              setError(null);
              showCopilotUsage().then(() => setAsked(true), (err) => setError(String(err)));
            },
          }}
          onClose={() => setAsks(false)}
        />
      )}
    </div>
  );
}
