/** When a bot works: at a time, or when something happens. Below the fields one sentence says what comes out of them. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, CircleDot, Clock, Folder, GitPullRequest, ListChecks, ShieldCheck, Upload, Webhook, Zap, type LucideIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { Bot, BotSpec, BotTrigger, BotWake } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { describeCron } from "@/lib/routineParser";
import { baseName, canReadGitHub, cleanGitHub, EVENTS, isGitHub, READER_HINT, READER_REQUIRED, specOf, type GitHubTrigger } from "@/routes/automationsModel";
import {
  FILE_WHENS, LIMITS, PACES, PATTERN_NAME, USUAL_WAKE, fileWhen, fill, folderOf, isEvent, times, wakeSentence,
  type EventTrigger, type FileWhen,
} from "./wakeWords";

export const ROUTINE_PRESETS = [
  { label: "Co 15 min", cron: "*/15 * * * *" },
  { label: "Co 30 min", cron: "*/30 * * * *" },
  { label: "Co godzinę", cron: "0 * * * *" },
  { label: "Codziennie 8:30", cron: "30 8 * * *" },
  { label: "Dni robocze 9:00", cron: "0 9 * * 1-5" },
];

type Source = EventTrigger["kind"];
const SOURCES: { kind: Source; name: string; Icon: LucideIcon; project: boolean }[] = [
  { kind: "fileChange", name: "Plik w folderze", Icon: Folder, project: false },
  { kind: "gitPush", name: "Push na gałąź", Icon: Upload, project: true },
  { kind: "testResult", name: EVENTS.testResult, Icon: ListChecks, project: true },
  { kind: "gitIssue", name: EVENTS.gitIssue, Icon: CircleDot, project: true },
  { kind: "gitPr", name: "PR na GitHubie", Icon: GitPullRequest, project: true },
  { kind: "webhook", name: "Webhook", Icon: Webhook, project: false },
];

const slug = (name: string) =>
  name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "bot";

export function GitHubFields({ value, change, agent, tr }: {
  value: GitHubTrigger; change: (next: GitHubTrigger) => void; agent: string; tr: (text: string) => string;
}) {
  return <>
    {value.kind === "testResult" && <>
      <label className="bz-pole">
        <span>{tr("Gałąź")}</span>
        <input className="bots-routine-input mono" placeholder={tr("Gałąź (puste = dowolna)")} value={value.branch ?? ""} onChange={(e) => change({ ...value, branch: e.target.value })} />
      </label>
      <label className="bz-pole">
        <span>{tr("Obudź, gdy")}</span>
        <select className="nb-select" value={value.failuresOnly === false ? "all" : "failed"} onChange={(e) => change({ ...value, failuresOnly: e.target.value !== "all" })}>
          <option value="failed">{tr("testy się nie udadzą")}</option>
          <option value="all">{tr("testy się skończą")}</option>
        </select>
      </label>
    </>}
    {value.kind === "gitIssue" && <label className="bz-pole">
      <span>{tr("Etykieta")}</span>
      <input className="bots-routine-input" placeholder={tr("Dowolne zgłoszenie")} value={value.label ?? ""} onChange={(e) => change({ ...value, label: e.target.value })} />
    </label>}
    <p className="bz-obce">
      <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
      <span>{tr(canReadGitHub(agent) ? READER_HINT : READER_REQUIRED)}</span>
    </p>
  </>;
}

export interface RoutineFormProps {
  bot: Bot;
  /** The routine to change; without one a new one is added. */
  edit?: EventTrigger;
  /** The way the owner chose before the form opened. */
  mode?: "time" | "event";
  /** The field that the owner came for. */
  focus?: "limit" | "folder";
  onAddSchedule: (bot: Bot, cron: string, task: string) => Promise<void>;
  onUpdateSpec: (bot: Bot, next: BotSpec) => Promise<void>;
  onClose: () => void;
  tr: (s: string) => string;
  toast: (s: string) => void;
}

export function RoutineForm({ bot, edit, mode: startMode = "event", focus, onAddSchedule, onUpdateSpec, onClose, tr, toast }: RoutineFormProps) {
  const id = useId();
  const file = edit?.kind === "fileChange" ? edit : undefined;
  const startWake = bot.wake ?? USUAL_WAKE;
  const [mode, setMode] = useState<"time" | "event">(edit ? "event" : startMode);
  const [source, setSource] = useState<Source>(edit?.kind ?? "fileChange");
  const [github, setGithub] = useState<GitHubTrigger | undefined>(edit && isGitHub(edit) ? edit : undefined);
  const [folder, setFolder] = useState(file ? folderOf(file, bot.projectPath) : "");
  const [when, setWhen] = useState<FileWhen>(file ? fileWhen(file) : "pdf");
  const [glob, setGlob] = useState(file?.glob ?? "**/*.txt");
  const [others, setOthers] = useState(false);
  const [task, setTask] = useState(file?.task ?? "");
  const [branch, setBranch] = useState(edit?.kind === "gitPush" ? edit.branch ?? "" : "");
  const [path, setPath] = useState(edit?.kind === "webhook" ? edit.path : slug(bot.name));
  const [cron, setCron] = useState(ROUTINE_PRESETS[0].cron);
  const [ownCron, setOwnCron] = useState("");
  const [wake, setWake] = useState<BotWake>(startWake);
  const [more, setMore] = useState(focus === "limit");
  const [saving, setSaving] = useState(false);
  const limitField = useRef<HTMLSelectElement>(null);
  const folderField = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  // The form takes the place of what was clicked, so the keyboard goes on in it.
  useEffect(() => {
    (focus === "limit" ? limitField : focus === "folder" ? folderField : first).current?.focus();
  }, [focus]);

  const timed = mode === "time";
  const usedCron = ownCron.trim() || cron;
  // Without a project there is no branch and no pull request. A routine from before stays to be changed.
  const sources = SOURCES.filter((s) => !s.project || bot.projectPath || s.kind === edit?.kind);

  const trigger = ((): BotTrigger => {
    if (timed) return { kind: "schedule", cron: usedCron };
    switch (source) {
      case "gitPush": return { kind: source, branch: branch.trim() || null };
      case "gitPr": case "gitIssue": case "testResult": return github?.kind === source ? github : { kind: source };
      case "webhook": return { kind: source, path: path.trim().replace(/^\/+/, "") };
      case "fileChange": {
        const rule = when === "pattern" ? { glob: glob.trim(), added: file && fileWhen(file) === "pattern" ? !!file.added : false } : FILE_WHENS[when];
        return {
          kind: source, glob: rule.glob,
          // The project of the bot may change later; a routine from before goes with it.
          ...(folder && !(file && !file.folder && folder === bot.projectPath) ? { folder } : {}),
          ...(rule.added ? { added: true } : {}),
          ...(task.trim() ? { task: task.trim() } : {}),
        };
      }
    }
  })();

  const ofFiles = trigger.kind === "fileChange" ? trigger : null;
  const complete = ofFiles ? !!folder && !!ofFiles.glob : trigger.kind !== "webhook" || !!trigger.path;
  const refused = (!!ofFiles && others) || (isGitHub(trigger) && (!bot.projectPath || !canReadGitHub(bot.agent)));
  const week = useQuery({
    queryKey: ["automation-week", folder, ofFiles?.glob, !!ofFiles?.added],
    queryFn: () => api.automationsWeek(folder, ofFiles!.glob, !!ofFiles!.added),
    enabled: isTauriRuntime() && !!ofFiles && complete,
    staleTime: 60_000,
    retry: false,
  });

  const chooseFolder = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const chosen = await open({ directory: true, multiple: false, defaultPath: folder || bot.projectPath || undefined, title: tr("Wybierz folder") });
      if (typeof chosen === "string") setFolder(chosen);
    } catch (e) {
      toast(String(e));
    }
  };

  const save = async (next: () => Promise<void>, said: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await next();
      toast(said);
      onClose();
    } catch (e) {
      toast(String(e));
      setSaving(false);
    }
  };

  const submit = () => {
    if (timed) return save(() => onAddSchedule(bot, usedCron, task), tr("Dodano rutynę · {label}").replace("{label}", describeCron(usedCron)));
    // One pull request trigger and one webhook are enough; folders and branches can be several.
    const alone = trigger.kind === "gitPr" || trigger.kind === "webhook";
    const saved = isGitHub(trigger) ? cleanGitHub(trigger) : trigger;
    const same = JSON.stringify(saved);
    const others = bot.triggers.filter((t) => t.kind !== "manual" && t !== edit && !(alone && t.kind === trigger.kind) && JSON.stringify(t) !== same);
    return save(
      () => onUpdateSpec(bot, { ...specOf(bot), triggers: [...others, saved], wake, paused: edit ? bot.paused : false }),
      `${tr("Zapisano.")} ${wakeSentence(saved, bot.projectPath, tr)}`,
    );
  };

  const remove = () => {
    const rest = bot.triggers.filter((t) => t !== edit);
    return save(() => onUpdateSpec(bot, { ...specOf(bot), triggers: rest.length ? rest : [{ kind: "manual" }] }), tr("Usunięto wyzwalacz."));
  };

  const arrows = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = (sources.findIndex((s) => s.kind === source) + step + sources.length) % sources.length;
    setSource(sources[at].kind);
    grid.current?.querySelectorAll<HTMLElement>("[role=radio]")[at]?.focus();
  };

  return (
    <div className="bots-insp-section">
      <span className="bots-insp-lbl">{tr("Kiedy bot ma pracować")}</span>
      <form className="bots-insp-card bz-form" onSubmit={(e) => { e.preventDefault(); if (complete && !refused) void submit(); }}>
        {!edit && (
          <div className="bz-seg" role="group" aria-label={tr("Kiedy bot ma pracować")}>
            <button type="button" ref={timed ? first : undefined} aria-pressed={timed} onClick={() => setMode("time")}><Clock size={14} aria-hidden="true" />{tr("O stałej porze")}</button>
            <button type="button" ref={timed ? undefined : first} aria-pressed={!timed} onClick={() => setMode("event")}><Zap size={14} aria-hidden="true" />{tr("Gdy coś się stanie")}</button>
          </div>
        )}

        {timed ? (
          <>
            <div className="bots-routine-chips">
              {ROUTINE_PRESETS.map((p) => (
                <button key={p.cron} type="button" className="bots-routine-chip" aria-pressed={!ownCron.trim() && cron === p.cron} onClick={() => { setCron(p.cron); setOwnCron(""); }}>{tr(p.label)}</button>
              ))}
            </div>
            <input className="bots-routine-input mono" aria-label={tr("Własny cron")} placeholder={tr("Lub własny cron (np. 0 18 * * 1-5)")} value={ownCron} onChange={(e) => setOwnCron(e.target.value)} />
          </>
        ) : (
          <>
            <div className="bz-zrodla" role="radiogroup" aria-label={tr("Co ma go obudzić")} ref={grid} onKeyDown={arrows}>
              {sources.map(({ kind, name, Icon }) => (
                <button key={kind} type="button" role="radio" aria-checked={kind === source} tabIndex={kind === source ? 0 : -1} ref={edit && kind === source ? first : undefined} onClick={() => setSource(kind)}>
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{tr(name)}</span>
                </button>
              ))}
            </div>

            {source === "fileChange" && (
              <>
                <div className="bz-pole">
                  <span id={`${id}-folder`}>{tr("Folder")}</span>
                  <button type="button" className="nb-select bz-folder clip" ref={folderField} aria-labelledby={`${id}-folder ${id}-chosen`} title={folder || undefined} onClick={() => void chooseFolder()}>
                    <span id={`${id}-chosen`} data-empty={!folder || undefined}>{folder ? baseName(folder) : tr("Wybierz folder")}</span>
                  </button>
                </div>
                <label className="bz-pole">
                  <span>{tr("Obudź, gdy")}</span>
                  <select className="nb-select" value={when} onChange={(e) => setWhen(e.target.value as FileWhen)}>
                    {(Object.keys(FILE_WHENS) as (keyof typeof FILE_WHENS)[]).map((k) => <option key={k} value={k}>{tr(FILE_WHENS[k].name)}</option>)}
                    <option value="pattern">{tr(PATTERN_NAME)}</option>
                  </select>
                </label>
                {when === "pattern" && (
                  <label className="bz-pole">
                    <span>{tr("Wzorzec")}</span>
                    <input className="bots-routine-input mono" placeholder="src/**/*" value={glob} onChange={(e) => setGlob(e.target.value)} />
                  </label>
                )}
                <label className="bz-pole">
                  <span>{tr("Kto wkłada tu pliki")}</span>
                  <select className="nb-select" value={others ? "others" : "own"} aria-describedby={others ? `${id}-others` : undefined} onChange={(e) => setOthers(e.target.value === "others")}>
                    <option value="own">{tr("Tylko ja i moje programy")}</option>
                    <option value="others">{tr("Także inne osoby")}</option>
                  </select>
                </label>
              </>
            )}
            {isGitHub(trigger) && <GitHubFields value={trigger} change={setGithub} agent={bot.agent} tr={tr} />}
            {source === "gitPush" && (
              <label className="bz-pole">
                <span>{tr("Gałąź")}</span>
                <input className="bots-routine-input mono" placeholder={tr("Gałąź (puste = dowolna)")} value={branch} onChange={(e) => setBranch(e.target.value)} />
              </label>
            )}
            {source === "webhook" && (
              <label className="bz-pole">
                <span>{tr("Adres")}</span>
                <input className="bots-routine-input mono" placeholder={tr("Ścieżka webhooka, np. raport-crm")} value={path} onChange={(e) => setPath(e.target.value)} />
              </label>
            )}
          </>
        )}

        {(timed || source === "fileChange") && (
          <label className="bz-pole">
            <span>{tr("Co ma zrobić")}</span>
            <textarea className="bots-routine-input" rows={2} placeholder={tr(timed ? "np. podsumuj, co się zmieniło" : "np. wypisz kwotę i termin płatności")} value={task} onChange={(e) => setTask(e.target.value)} />
          </label>
        )}

        {!timed && (
          <details className="bz-wiecej" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
            <summary><span>{fill(tr("{pace}, najwyżej {times} dziennie"), { pace: tr(PACES[wake.pace]), times: times(wake.limit, tr) })}</span><ChevronDown size={14} aria-hidden="true" /></summary>
            <div>
              <label className="bz-pole">
                <span>{tr("Jak często")}</span>
                <select className="nb-select" value={wake.pace} onChange={(e) => setWake({ ...wake, pace: e.target.value as BotWake["pace"] })}>
                  {(Object.keys(PACES) as BotWake["pace"][]).map((p) => <option key={p} value={p}>{tr(PACES[p])}</option>)}
                </select>
              </label>
              <label className="bz-pole">
                <span>{tr("Najwyżej dziennie")}</span>
                <select className="nb-select" ref={limitField} value={wake.limit} onChange={(e) => setWake({ ...wake, limit: Number(e.target.value) })}>
                  {[...new Set([...LIMITS, wake.limit])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{times(n, tr)}</option>)}
                </select>
              </label>
              <div className="between bz-noc">
                <span>{tr("W nocy zbieraj, obudź rano")}</span>
                <button type="button" className="switch" role="switch" aria-checked={wake.night} aria-label={tr("W nocy zbieraj, obudź rano")} onClick={() => setWake({ ...wake, night: !wake.night })} />
              </div>
            </div>
          </details>
        )}

        {ofFiles && refused && (
          <p className="bz-obce" id={`${id}-others`}>
            <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>{tr("Takie pliki bot ma czytać bez narzędzi i haseł, a tego Desk jeszcze nie umie. Wybierz folder, do którego wkładasz pliki tylko Ty.")}</span>
          </p>
        )}

        <div className="bz-zdanie" aria-live="polite">
          <strong>{timed ? fill(tr("Obudzi się: {when}."), { when: tr(describeCron(usedCron)).replace(/^\p{L}/u, (c) => c.toLowerCase()) })
            : complete ? wakeSentence(trigger, bot.projectPath, tr)
            : source === "fileChange" && !folder ? tr("Wybierz folder, a Desk będzie go pilnował.") : tr("Uzupełnij pola powyżej.")}</strong>
          {ofFiles && complete && week.data !== undefined && <span>{fill(tr("W ostatnim tygodniu: {times}."), { times: times(week.data, tr) })}</span>}
          {ofFiles && complete && week.error && <span className="bz-teraz" data-zle="amber">{String(week.error)}</span>}
        </div>

        <div className="bz-przyciski">
          {edit && <button type="button" className="btn-ghost btn-sm bz-usun" disabled={saving} onClick={() => void remove()}>{tr("Usuń")}</button>}
          <button type="button" className="btn-ghost btn-sm" onClick={onClose}>{tr("Anuluj")}</button>
          <button type="submit" className="btn-primary btn-sm" disabled={saving || !complete || refused}>{tr("Zapisz")}</button>
        </div>
      </form>
    </div>
  );
}

/** The routine that a card in the conversation wants to change. */
export const firstEvent = (bot: Bot) => bot.triggers.find(isEvent);
