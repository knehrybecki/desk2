/** At the end of the conversation: why the bot sleeps although something waits for it, and what the owner can do. */
import { CircleX, Lock, Moon, SkipForward, type LucideIcon } from "lucide-react";
import type { Bot } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { baseName, fmtRunTime, isGitHub } from "@/routes/automationsModel";
import type { AskRoutine } from "./Routines";
import { fill, folderOf, hour, stateOf, thingsWait, times, troubled, type StateKind } from "./wakeWords";
import "./report.css";

const SIGNS: Record<StateKind, { state: string; Icon: LucideIcon }> = {
  trouble: { state: "denied", Icon: Lock },
  stopped: { state: "failed", Icon: CircleX },
  limit: { state: "skipped", Icon: SkipForward },
  night: { state: "quiet", Icon: Moon },
};

export interface WakeCardProps {
  bot: Bot;
  now: number;
  busy: boolean;
  onWake: () => void;
  onLook: () => void;
  onRoutine: (ask: AskRoutine) => void;
  /** To the model and the fallback of the bot. */
  onEdit: () => void;
}

export function WakeCard({ bot, now, busy, onWake, onLook, onRoutine, onEdit }: WakeCardProps) {
  const tr = useTr();
  const kind = stateOf(bot);
  if (!kind) return null;
  const s = bot.wakes!;
  const { state, Icon } = SIGNS[kind];
  const at = troubled(bot);
  const files = at?.kind === "fileChange" ? at : null;
  const wait = thingsWait(bot, s.waiting, tr);

  const words: Record<StateKind, { title: string; meta: string; at: number | null; text: string[] }> = {
    trouble: {
      title: files ? tr("Nie mogę sprawdzić folderu") : at && isGitHub(at) ? tr("Nie mogę sprawdzić GitHuba") : tr("Nie mogę sprawdzić zmian"),
      meta: files ? baseName(folderOf(files, bot.projectPath)) : baseName(bot.projectPath),
      at: s.trouble?.sinceMs ?? null,
      text: [
        `${s.trouble?.text ?? ""} ${tr("Bot śpi i nic nie zużywa.")}`.trim(),
        tr(files ? "Gdy folder wróci, Desk porówna go z tym, co widział ostatnio, więc żaden nowy plik nie przepadnie." : "Gdy dostęp wróci, Desk sprawdzi wszystko, co przyszło w tym czasie."),
      ],
    },
    stopped: {
      title: tr("Budzenie wstrzymane"), meta: tr("Trzy nieudane prace z rzędu"), at: null,
      text: [`${tr("Żeby nie tracić limitu, bot nie obudzi się sam.")}${s.waiting ? ` ${wait}.` : ""}`],
    },
    limit: {
      title: tr("Limit na dziś wykorzystany"), meta: fill(tr("Obudził się {times}"), { times: times(s.woken, tr) }), at: s.sinceMs,
      text: [`${wait}. ${tr("Jutro bot zajmie się tym w jednej pracy.")}`],
    },
    night: {
      title: tr("Zbiera do rana"), meta: tr("W nocy bot śpi"), at: s.sinceMs,
      text: [`${wait}. ${s.untilMs ? fill(tr("Bot zajmie się tym o {time} w jednej pracy."), { time: hour(s.untilMs) }) : tr("Bot zajmie się tym rano w jednej pracy.")}`],
    },
  };
  const { title, meta, at: since, text } = words[kind];

  return (
    <article className="br" data-state={state} data-wake={kind} aria-label={title}>
      <header className="br-head">
        <span className="br-sign" data-state={state}><Icon size={20} strokeWidth={1.75} aria-hidden="true" /></span>
        <div className="br-heading"><h3>{title}</h3><p className="br-meta">{meta}</p></div>
        {since !== null && <span className="br-time">{fmtRunTime(since, now, tr)}</span>}
      </header>
      <div className="br-body">{text.map((p) => <p key={p}>{p}</p>)}</div>
      <div className="br-foot">
        {kind === "trouble" && <button type="button" className="br-btn br-primary" onClick={onLook}>{tr("Sprawdź ponownie")}</button>}
        {files && <button type="button" className="br-btn" onClick={() => onRoutine({ trigger: files, focus: "folder" })}>{tr("Zmień folder")}</button>}
        {kind === "stopped" && <button type="button" className="br-btn br-primary" disabled={busy} onClick={onWake}>{tr("Spróbuj teraz")}</button>}
        {kind === "stopped" && <button type="button" className="br-btn" onClick={onEdit}>{tr("Zmień model")}</button>}
        {(kind === "limit" || kind === "night") && <button type="button" className="br-btn" disabled={busy} onClick={onWake}>{tr("Obudź teraz")}</button>}
        {kind === "limit" && <button type="button" className="br-btn br-quiet" onClick={() => onRoutine({ focus: "limit" })}>{tr("Zmień limit")}</button>}
      </div>
    </article>
  );
}
