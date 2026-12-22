import { ComputerPermissionsPanel, FullDiskPanel } from "@/components/ComputerControl";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import type { Layout } from "@desk2/protocol";
import { THEMES as TERMINAL_THEMES, themeById } from "@/lib/themes";
import { WINDOW_THEMES } from "@/lib/windowThemes";
import { fmtHint } from "@/lib/platform";
import type { Lang, MessageKey } from "@/i18n";
import { useDesk } from "@/state/deskContext";
import { unhideProject } from "@/state/hiddenProjects";
import { forgetKeptWords } from "@/lib/autocorrect";
import { setPrefs, usePrefs, useT } from "@/state/prefs";
import { Seg } from "@/components/ui/seg";
import { Switch } from "@/components/ui/switch";
import { Kbd } from "@/components/ui/kbd";
import { WindowThemePreview } from "@/components/WindowThemePreview";
import { IconCheck } from "@/components/icons";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useToast } from "@/components/ui/toast";
import { useGestures } from "@/state/gestures";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Component as OptionsLogic } from "./dc/options.logic";
import { browserReport, browserSection, type BrowserRequest } from "./agentBrowser";
import optionsTemplate from "./dc/options.tpl.html?raw";
import { ONBOARDING_ROUTE } from "@/lib/onboarding";
import {
  CLICK_APPROVAL_OPTIONS,
  CLICK_GROUNDER_OPTIONS,
  CLICK_MODEL_OPTIONS,
  MIC_MODE_OPTIONS,
  TTS_MODE_OPTIONS,
  useVoiceDefaults,
  VOICE_AGENT_OPTIONS,
  LIVE_MODEL_OPTIONS,
  setLiveModel,
  useLiveModel,
  VOICE_PRESETS,
  type ClickApprovalMode,
  type ClickGrounderMode,
  type DefaultVoiceAgent,
  type MicTriggerMode,
  type TtsOutputMode,
} from "@/lib/voiceDefaults";
import { LocalWorkerSection } from "./LocalWorkerSection";
import { LiveLookPicker } from "@/components/LiveLookPicker";
import { DictationSettingsCard } from "@/components/DictationSettingsCard";

type Tab = "general" | "dropdown" | "shortcuts" | "agents" | "chat" | "browser" | "orchestration" | "projects" | "coffee" | "updates" | "privacy";

const GROUPS: { name: MessageKey; items: [Tab, string][] }[] = [
  { name: "opt.g.interface", items: [
    ["general", "M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1M17 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0m8 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0"],
    ["dropdown", "M3 4h18v16H3zM3 8h18m-9 3v6m-3-3 3 3 3-3"],
    ["shortcuts", "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 15h8"],
  ] },
  { name: "opt.g.work", items: [
    ["agents", "M12 7V3H9M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM1 13h2m18 0h2M8 12v2m8-2v2"],
    ["chat", "M21 11a8 8 0 0 1-8 8H5l-3 3V11a8 8 0 0 1 8-8h3a8 8 0 0 1 8 8M7 9h10M7 13h6"],
    ["browser", "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"],
    ["orchestration", "M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4M6 16v-2h12v2"],
    ["projects", "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    ["coffee", "M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM6 2v2m4-2v2m4-2v2"],
  ] },
  { name: "opt.g.app", items: [
    ["updates", "M12 16V4m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
    ["privacy", "m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6"],
  ] },
];

const LANGS: { id: Lang; label: string }[] = [
  { id: "pl", label: "Polski" },
  { id: "en", label: "English" },
];

/** +/- number field (.opt-stepper) clamped to [min, max]. */
function Stepper({
  value, min, max, onChange, disabled, labels, suffix,
}: {
  value: number; min: number; max: number; onChange: (n: number) => void; disabled?: boolean; suffix?: string;
  labels: { down: string; up: string; input: string };
}) {
  const [raw, setRaw] = useState(String(value));
  useEffect(() => setRaw(String(value)), [value]);
  const bound = (n: number) => Math.max(min, Math.min(max, Math.round(Number(n) || 0)));
  const v = bound(value);
  return (
    <div className="opt-stepper">
      <button type="button" className="icon-btn" aria-label={labels.down} disabled={disabled || v <= min} onClick={() => onChange(bound(v - 1))}>−</button>
      <input
        type="number" aria-label={labels.input} min={min} max={max} value={raw} disabled={disabled}
        onChange={(e) => setRaw(e.target.value)}
        onBlur={() => onChange(bound(Number(raw)))}
      />
      {suffix && <span className="mono muted" style={{ paddingRight: 6 }}>{suffix}</span>}
      <button type="button" className="icon-btn" aria-label={labels.up} disabled={disabled || v >= max} onClick={() => onChange(bound(v + 1))}>+</button>
    </div>
  );
}

/** The section that a link names: `#/settings?tab=agents`. */
function linkedTab(search: unknown): Tab | undefined {
  const id = (search as { tab?: unknown }).tab;
  return GROUPS.flatMap((g) => g.items).find(([i]) => i === id)?.[0];
}

const TAB_KEYWORDS: Record<Tab, string> = {
  general: "ogólne język motyw terminal czcionka układ soczewki vpn prompt ai",
  dropdown: "dropdown wysuwane okno animacja wysokość",
  shortcuts: "skróty klawisze kombinacje",
  agents: "agenci wygląd czat terminal domyślny agent uprawnienia yolo auto zgody aktualizacje cli cache timer licznik lider",
  chat: "czat głos wygląd kontrast dopasuj do terminala klikanie mikrofon tts piper reverb dyktowanie whisper claude antigravity freefall pasek hej desk zorza kula fala",
  browser: "przeglądarka komputer sterowanie fn profil cookies chrome",
  orchestration: "orkiestracja mcp serwer worker limit",
  projects: "projekty start foldery autostart",
  coffee: "kawa usypianie klapka bateria",
  updates: "aktualizacje wersja github",
  privacy: "prywatność dane blokada schowek",
};

export function SettingsView() {
  const t = useT();
  const tr = useTr();
  const { lang, windowTheme, term } = usePrefs();
  const { version, isDev } = useDesk();
  const location = useRouterState({ select: (s) => s.location });
  const [tab, setTab] = useState<Tab>(linkedTab(location.search) ?? "general");
  // A new location comes with every link, also one to the address that is open already.
  useEffect(() => {
    const linked = linkedTab(location.search);
    if (linked) setTab(linked);
  }, [location]);
  const [search, setSearch] = useState("");

  const q = search.trim().toLowerCase();
  const filteredGroups = GROUPS.map((g) => ({
    ...g,
    items: g.items.filter(([id]) => {
      if (!q) return true;
      const label = t(`opt.t.${id}` as MessageKey).toLowerCase();
      return label.includes(q) || id.includes(q) || TAB_KEYWORDS[id].includes(q);
    }),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="scr stage-bg desk-options" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="opt-rail glass stack">
        <div className="between" style={{ padding: "0 10px" }}>
          <span className="title">{t("opt.title")}</span>
          <Kbd chord="⌘O" />
        </div>
        <div className="opt-search-wrap">
          <svg className="opt-search-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>
          <input
            type="search"
            className="opt-search"
            aria-label={tr("Szukaj w opcjach")}
            placeholder={tr("Szukaj w opcjach…")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <nav aria-label={t("opt.categories")} className="stagger">
          {filteredGroups.map((g) => (
            <div key={g.name}>
              <div className="overline">{t(g.name)}</div>
              {g.items.map(([id, icon]) => (
                <button key={id} type="button" className="nav-btn" aria-pressed={tab === id} data-active={tab === id} onClick={() => setTab(id)}>
                  <span>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
                    {t(`opt.t.${id}` as MessageKey)}
                  </span>
                  {tab === id && <span className="dot dot--accent" />}
                </button>
              ))}
            </div>
          ))}
          {filteredGroups.length === 0 && (
            <p className="muted opt-search-empty">{tr("Brak pasujących opcji.")}</p>
          )}
        </nav>
        <div className="row muted" style={{ marginTop: "auto", padding: "28px 10px 0" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3" /><path d="m6 9 3 3-3 3m6 0h5" /></svg>
          {isDev ? "Desk Dev" : "Desk"}{version ? <> <span className="mono">{version}</span></> : null}
        </div>
      </aside>
      {tab === "general" ? <General lang={lang} windowTheme={windowTheme} term={term} /> : (
        <div className="opt-panel">
          <OtherSections tab={tab} />
          {tab === "chat" && <div className="page" style={{ paddingTop: 0 }}><VoiceAndDictationSettings /></div>}
          {tab === "browser" && <div className="page" style={{ paddingTop: 0 }}><div className="stack" style={{ gap: 16 }}><ComputerPermissionsPanel /><FullDiskPanel /></div></div>}
          {tab === "agents" && <div className="page" style={{ paddingTop: 0 }}><LocalWorkerSection /></div>}
        </div>
      )}
    </div>
  );
}

function VoiceAndDictationSettings() {
  const tr = useTr();
  const {
    preset,
    applyPreset,
    micMode,
    setMicMode,
    voiceAgent,
    setVoiceAgent,
    clickModelIdx,
    setClickModelIdx,
    clickGrounder,
    setClickGrounder,
    clickApproval,
    setClickApproval,
    ttsMode,
    setTtsMode,
  } = useVoiceDefaults();
  const liveModel = useLiveModel();
  const marked = <T extends string>(o: { id: T; label: string; recommended?: true }) => ({
    id: o.id,
    label: o.recommended ? `${o.label} (${tr("zalecane")})` : o.label,
  });

  return (
    <div className="stack" style={{ gap: 22 }}>
      <div className="surface card stack" style={{ gap: 14 }}>
        <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
          <div>
            <h2 className="section">{tr("Głos i klikanie po ekranie (4 sloty · Lokalny / Subskrypcja)")}</h2>
            <span className="opt-hint">{tr("Zero kluczy API. Wybrana konfiguracja działa wszędzie: Start, Rozmowa, Boty, pasek Desk i „Hej Desk”.")}</span>
          </div>
          {preset === "custom" && <span className="badge">{tr("Własny miks")}</span>}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 8 }}>
          {VOICE_PRESETS.map((p) => {
            const active = preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className="surface lift"
                aria-pressed={active}
                onClick={() => applyPreset(p.id)}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 10,
                  cursor: "pointer",
                  border: active ? "1px solid var(--accent)" : "1px solid var(--hairline)",
                  background: active ? "color-mix(in oklab, var(--accent) 10%, var(--canvas))" : "var(--canvas)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div className="between" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 13 }}>{p.label}</strong>
                  <span className="badge" style={{ fontSize: 10 }}>{tr(p.badge)}</span>
                </div>
                <span className="opt-hint" style={{ fontSize: 11, lineHeight: "15px" }}>{p.desc}</span>
              </button>
            );
          })}
        </div>

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("1. Mikrofon / Wyzwalanie")}</span>
            <span className="opt-hint">{MIC_MODE_OPTIONS.find((o) => o.id === micMode)?.hint}</span>
          </div>
          <Seg
            label={tr("Tryb mikrofonu")}
            value={micMode}
            onChange={(v) => setMicMode(v as MicTriggerMode)}
            options={MIC_MODE_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
          />
        </div>

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("2. Mózg rozmowy (Planner)")}</span>
            <span className="opt-hint">{VOICE_AGENT_OPTIONS.find((o) => o.id === voiceAgent)?.hint}</span>
          </div>
          <Seg
            label={tr("Domyślny model rozmowy na żywo")}
            value={voiceAgent}
            onChange={(v) => setVoiceAgent(v as DefaultVoiceAgent)}
            options={VOICE_AGENT_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
          />
        </div>

        {voiceAgent === "claude" && (
          <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
            <div>
              <span>{tr("2a. Model Claude w rozmowie")}</span>
              <span className="opt-hint">{tr("Myśli i wykonuje polecenia w rozmowie na żywo i po „Hej Desk”. Sam głos to osobny model Claude i na niego ten wybór nie działa.")}</span>
            </div>
            <Seg
              label={tr("Model Claude w rozmowie na żywo")}
              value={liveModel}
              onChange={setLiveModel}
              options={LIVE_MODEL_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
            />
          </div>
        )}

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("3a. Celownik klikania (Grounding)")}</span>
            <span className="opt-hint">{CLICK_GROUNDER_OPTIONS.find((o) => o.id === clickGrounder)?.hint}</span>
          </div>
          <Seg
            label={tr("Celownik klikania")}
            value={clickGrounder}
            onChange={(v) => setClickGrounder(v as ClickGrounderMode)}
            options={CLICK_GROUNDER_OPTIONS.map(marked)}
          />
        </div>

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("3b. Model wizyjny do klikania")}</span>
            <span className="opt-hint">{CLICK_MODEL_OPTIONS.find((o) => o.idx === clickModelIdx)?.fullName}</span>
          </div>
          <Seg
            label={tr("Domyślny model do klikania")}
            value={String(clickModelIdx)}
            onChange={(v) => setClickModelIdx(Number(v))}
            options={CLICK_MODEL_OPTIONS.map((o) => ({ id: String(o.idx), label: o.label }))}
          />
        </div>

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("3c. Zgody klikania (Bezpieczeństwo)")}</span>
            <span className="opt-hint">{CLICK_APPROVAL_OPTIONS.find((o) => o.id === clickApproval)?.hint}</span>
          </div>
          <Seg
            label={tr("Poziom zgód klikania")}
            value={clickApproval}
            onChange={(v) => setClickApproval(v as ClickApprovalMode)}
            options={CLICK_APPROVAL_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
          />
        </div>

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("4. Głos wyjściowy (TTS)")}</span>
            <span className="opt-hint">{TTS_MODE_OPTIONS.find((o) => o.id === ttsMode)?.hint}</span>
          </div>
          <Seg
            label={tr("Silnik głosu wyjściowego")}
            value={ttsMode}
            onChange={(v) => setTtsMode(v as TtsOutputMode)}
            options={TTS_MODE_OPTIONS.map(marked)}
          />
        </div>

        <div className="stack" style={{ gap: 8 }}>
          <div>
            <span>{tr("5. Wygląd rozmowy na żywo")}</span>
            <span className="opt-hint">{tr("Pokazuje się po „Hej Desk” i w każdej rozmowie głosowej. Najedź na obrazek, żeby zobaczyć ruch.")}</span>
          </div>
          <LiveLookPicker />
        </div>
      </div>

      <DictationSettingsCard />
    </div>
  );
}

function General({ lang, windowTheme, term }: { lang: Lang; windowTheme: string; term: string }) {
  const { autocorrect } = usePrefs();
  const t = useT();
  const tr = useTr();
  const navigate = useNavigate();
  const gestures = useGestures();
  const { layout, updateLayout, sessions } = useDesk();
  const qc = useQueryClient();
  const terminal = themeById(term);

  const pickLang = (l: Lang) => {
    setPrefs({ lang: l });
    void updateLayout({ language: l });
  };
  const pickTerm = (id: string) => {
    setPrefs({ term: id });
    void updateLayout({ theme: id });
  };

  const columns = layout?.columns ?? 3;
  const winPlace = layout?.winPlace ?? true;
  const dropPathSupported = isDropPathSupported();
  const dropPath = layout?.dropPath ?? true;
  const lensesOn = layout?.lenses ?? true;
  const lensesOff = layout?.lensesOff ?? [];

  const promptAi = layout?.promptAi ?? { enabled: false, url: "", model: "" };
  const patchPrompt = (patch: Partial<typeof promptAi>) => void updateLayout({ promptAi: { ...promptAi, ...patch } });
  const [server, setServer] = useState(promptAi.url);
  const [model, setModel] = useState(promptAi.model);
  const [conf, setConf] = useState("");
  const [vpnError, setVpnError] = useState(false);
  const [vpnRemoved, setVpnRemoved] = useState(false);
  useEffect(() => { setServer(promptAi.url); setModel(promptAi.model); }, [promptAi.url, promptAi.model]);

  const { data: vpnServer } = useQuery({ queryKey: ["prompt-ai-vpn"], queryFn: () => api.promptAiVpn() });
  const saveVpn = useMutation({
    mutationFn: (c: string) => api.setPromptAiVpn(c),
    onSuccess: (srv) => { qc.setQueryData(["prompt-ai-vpn"], srv); setConf(""); },
  });

  const font = layout?.fontSize ?? 13;
  const stepper = { down: t("opt.fontDown"), up: t("opt.fontUp"), input: t("opt.fontInput") };
  const autoPlace = layout?.autoLayout ?? true;
  const browserBrave = (layout?.browser ?? "auto") !== "system";

  const row = (label: React.ReactNode, control: React.ReactNode) => <div className="between"><span>{label}</span>{control}</div>;

  return (
    <section className="opt-panel" aria-label={t("opt.t.general")}>
      <div className="page view-fade">
        <h1 className="hero-title">{t("opt.t.general")}</h1>
        <div className="between">
          <div><h2 className="section">{t("gestures.option")}</h2><span className="opt-hint">{t("gestures.optionHint")}</span></div>
          <Switch checked={gestures.enabled} onChange={gestures.setEnabled} label={t("gestures.option")} />
        </div>
        <div className="between">
          <div><h2 className="section">{t("nav.onb")}</h2></div>
          <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: ONBOARDING_ROUTE })}>{t("onboard.reopen")}</button>
        </div>
        <div className="between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 18 }}>
          <div><h2 className="section">{t("opt.language")}</h2><span className="opt-hint">{t("opt.languageHint")}</span></div>
          <Seg label={t("opt.language")} value={lang} onChange={pickLang} options={LANGS.map((l) => ({ id: l.id, label: l.label }))} />
        </div>

        <div className="stack">
          <h2 className="section">{t("opt.windowTheme")}</h2>
          <div className="opt-themes stagger" role="group" aria-label={t("opt.windowTheme")} style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
            {WINDOW_THEMES.map((skin) => {
              const selected = windowTheme === skin.id;
              return (
                <button key={skin.id} type="button" className="opt-choice lift" aria-pressed={selected} onClick={() => setPrefs({ windowTheme: skin.id })}>
                  <WindowThemePreview theme={skin} selected={selected} />
                </button>
              );
            })}
          </div>
        </div>

        <div className="stack">
          <div className="between"><h2 className="section">{t("opt.terminalTheme")}</h2><span className="mono muted" aria-live="polite">{terminal.name}</span></div>
          <div className="opt-terms stagger" role="group" aria-label={t("opt.terminalTheme")}>
            {TERMINAL_THEMES.map((sw) => {
              const selected = terminal.id === sw.id;
              return (
                <button key={sw.id} type="button" className="opt-choice lift" aria-label={sw.name} title={sw.name} aria-pressed={selected} onClick={() => pickTerm(sw.id)}>
                  <span className="mono opt-prompt" style={{ background: sw.bg, color: sw.fg }} aria-hidden="true">
                    <span style={{ opacity: 0.7 }}>$</span> ls <i />
                    {selected && <IconCheck width={14} height={14} />}
                  </span>
                  <span className="opt-term-name">{sw.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="surface card stack">
          <div className="between">
            <div><h2 className="section">{t("opt.font")}</h2><span className="opt-hint">{fmtHint(t("opt.fontHint"))}</span></div>
            <Stepper value={font} min={11} max={28} labels={stepper} suffix="px" onChange={(n) => void updateLayout({ fontSize: n })} />
          </div>
          <div className="row mono" style={{ overflow: "auto", whiteSpace: "nowrap", background: "var(--terminal-bg)", color: "var(--terminal-fg)", padding: "14px 16px", borderRadius: 9, border: "1px solid var(--hairline)", fontSize: font, lineHeight: 1.5 }}>
            <span style={{ opacity: 0.75 }}>{isTauriRuntime() ? t("opt.font") : "~/acme-crm"}</span><span style={{ opacity: 0.65 }}>(main)</span><span>$ pnpm dev</span>
            <i className="cursor" style={{ height: "1.15em", width: ".56em", flex: "none" }} />
          </div>
        </div>

        <div className="stack">
          <h2 className="section">{t("opt.layout")}</h2>
          <div className="surface list opt-list">
            {row(t("opt.autoPlace"), <Switch label={t("opt.autoPlace")} checked={autoPlace} onChange={(v) => void updateLayout({ autoLayout: v })} />)}
            <div className="between">
              <div>{t("opt.columns")}<span className="opt-hint">{fmtHint(t("opt.columnsHint"))}</span></div>
              <Stepper value={columns} min={1} max={8} disabled={autoPlace} labels={{ down: t("opt.columnsLess"), up: t("opt.columnsMore"), input: t("opt.columns") }} onChange={(n) => void updateLayout({ columns: n })} />
            </div>
            {row(tr("Pasek stanu"), <Switch label={tr("Pasek stanu")} checked={layout?.statusBar !== false} onChange={(v) => void updateLayout({ statusBar: v })} />)}
            {row(t("opt.autocorrect"), <Switch label={t("opt.autocorrect")} checked={autocorrect} onChange={(v) => { if (!v) forgetKeptWords(); setPrefs({ autocorrect: v }); }} />)}
            {row(t("opt.notify"), <Switch label={t("opt.notify")} checked={layout?.notifications ?? true} onChange={(v) => void updateLayout({ notifications: v })} />)}
            {row(t("opt.winPlace"), <Switch label={t("opt.winPlaceAria")} checked={winPlace} onChange={(v) => void updateLayout({ winPlace: v })} />)}
            <div className="between">
              <div>
                {t("opt.dropPath")}
                {!dropPathSupported && <span className="opt-hint">{t("opt.dropPathHintNonMac")}</span>}
              </div>
              <Switch
                label={t("opt.dropPathAria")}
                checked={dropPathSupported && dropPath}
                disabled={!dropPathSupported}
                onChange={(v) => {
                  if (dropPathSupported) void updateLayout({ dropPath: v });
                }}
              />
            </div>
            <div className="between">
              <div>{t("opt.tmux")}<span className="opt-hint">{t("opt.tmuxHint")}</span></div>
              <Switch label={t("opt.tmux")} checked={layout?.tmuxMenu ?? false} onChange={(v) => void updateLayout({ tmuxMenu: v })} />
            </div>
            <div className="between">
              <div>
                {t("opt.lenses")}
                <span className="opt-hint">{t("opt.lensesHint")}</span>
              </div>
              <Switch
                label={t("opt.lensesAria")}
                checked={lensesOn}
                onChange={(v) => void updateLayout({ lenses: v })}
              />
            </div>
            <div className="stack" style={{ gap: 8, paddingBlock: 8 }}>
              <span className="opt-hint">{t("opt.lensesSessions")}</span>
              {sessions.length === 0 ? (
                <span className="muted">{t("opt.lensesNoSessions")}</span>
              ) : (
                sessions.map((s) => {
                  const on = lensesOn && !lensesOff.includes(s.slug);
                  return (
                    <div className="between" key={s.slug}>
                      <span className="mono">{s.agent} · {s.path.split(/[\\/]/).filter(Boolean).pop() ?? s.slug}</span>
                      <Switch
                        label={t("opt.lensesSession", { s: s.slug })}
                        checked={on}
                        disabled={!lensesOn}
                        onChange={(v) => {
                          const next = new Set(lensesOff);
                          if (v) next.delete(s.slug);
                          else next.add(s.slug);
                          void updateLayout({ lensesOff: [...next] });
                        }}
                      />
                    </div>
                  );
                })
              )}
            </div>
            <div className="between wrap">
              <span>{t("opt.external")}</span>
              <div className="stack" role="radiogroup" aria-label={t("opt.external")}>
                <label className="check"><input type="radio" name="opt-browser" checked={browserBrave} onChange={() => void updateLayout({ browser: "auto" })} />{t("opt.brave")}</label>
                <label className="check"><input type="radio" name="opt-browser" checked={!browserBrave} onChange={() => void updateLayout({ browser: "system" })} />{t("opt.systemBrowser")}</label>
              </div>
            </div>
          </div>
        </div>

        <div className="stack">
          <h2 className="section">{t("opt.polishTitle")}</h2>
          <div className="surface card stack" style={{ gap: 18 }}>
            {row(t("opt.polish"), <Switch label={t("opt.polish")} checked={promptAi.enabled} onChange={(v) => patchPrompt({ enabled: v })} />)}
            <div className="opt-fields">
              <label className="lbl">{t("opt.server")}<input className="field mono" type="url" value={server} spellCheck={false} onChange={(e) => setServer(e.target.value)} onBlur={() => patchPrompt({ url: server })} /></label>
              <label className="lbl">{t("opt.model")}<input className="field mono" value={model} spellCheck={false} placeholder={t("opt.modelPlaceholder")} onChange={(e) => setModel(e.target.value)} onBlur={() => patchPrompt({ model })} /></label>
            </div>
            <hr className="hr" />
            <label className="lbl">{t("opt.vpn")}<textarea className="field mono" rows={4} value={conf} spellCheck={false} placeholder={t("opt.vpnPlaceholder")} onChange={(e) => setConf(e.target.value)} /></label>
            {vpnError && <div role="alert" className="t-rose">{t("opt.vpnError")}</div>}
            <div className="between wrap">
              <div role="status">
                {vpnServer && <span className="row t-emerald"><span className="dot dot--emerald" />{t("opt.vpnSaved")} <span className="mono">{vpnServer}</span></span>}
                {vpnRemoved && !vpnServer && <span className="muted">{t("opt.vpnRemoved")}</span>}
              </div>
              <div className="row wrap">
                <button type="button" className="btn-ghost" disabled={!vpnServer} onClick={() => { saveVpn.mutate(""); setVpnRemoved(true); }}>{t("opt.vpnClear")}</button>
                <button type="button" className="btn-primary" onClick={() => { if (!conf.trim()) { setVpnError(true); return; } setVpnError(false); setVpnRemoved(false); saveVpn.mutate(conf); }}>{t("opt.vpnSave")}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Every Opcje section except "Ogólne": the mockup template (Opcje.dc.html) on the real backend. */
function OtherSections({ tab }: { tab: Tab }) {
  const tr = useTr();
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { layout, projects, sessions, hiddenSessions, agents, version: deskVersion, isDev, supportDir, tmuxSocket, updateLayout } = useDesk();
  const { data: coffee } = useQuery({ queryKey: ["coffee"], queryFn: () => api.coffeeStatus() });
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  const browserKey = ["agentBrowser", layout?.browser];
  const changeBrowser = useMutation({
    mutationFn: async (action: BrowserRequest) => {
      if (action === "recheck") return { status: await api.agentBrowserStatus(true), changed: false, message: null, action };
      if (action === "openFda") {
        await api.agentBrowserOpenFda();
        return { status: await api.agentBrowserStatus(true), changed: false, message: "Otwarto ustawienia Pełnego dostępu do dysku.", action };
      }
      if (typeof action === "string") return { status: await api.agentBrowserApply(action), changed: true, message: null, action };
      if (action.kind === "importCookies") return { ...(await api.agentBrowserImportCookies(action.sourceId)), action };
      if (action.kind === "importProfiles") return { ...(await api.agentBrowserImportProfiles(action.sourceIds)), action };
      if (action.kind === "importFolder") return { ...(await api.agentBrowserImportFolder(action.browser)), action };
      if (action.kind === "refreshProfile") return { ...(await api.agentBrowserRefreshProfile(action.profileId)), action };
      if (action.kind === "setDefaultProfile") return { ...(await api.agentBrowserSetDefaultProfile(action.profileId)), action };
      return { ...(await api.agentBrowserRemoveProfile(action.profileId)), action };
    },
    onSuccess: async ({ status, changed, message, action }) => {
      await qc.cancelQueries({ queryKey: browserKey });
      qc.setQueryData(browserKey, status);
      if (typeof action !== "string" && action.kind === "importProfiles" && changed) {
        setSelectedSources([]);
      }
      if (action === "install" || action === "recheck") {
        toast(status.preview ? t("opt.browser.preview") : browserReport(status, t));
      } else if (message) {
        toast(message);
      }
    },
    onError: (error) => {
      toast(String(error));
      void qc.invalidateQueries({ queryKey: browserKey });
    },
  });
  const browser = useQuery({
    queryKey: browserKey, queryFn: () => api.agentBrowserStatus(), retry: false,
    enabled: !!layout && (tab === "browser" || tab === "orchestration"),
    refetchOnMount: "always",
    // Avoid hammering Windows share_mode(0) lock probes every 3 s while Options is open.
    refetchInterval: ({ state }) => tab === "browser" && !changeBrowser.isPending &&
      (state.data?.browserUse || state.data?.profile === "signingIn")
      ? (state.data?.platform === "windows" ? 30000 : 3000)
      : false,
  });
  const toggleSource = (sourceId: string) =>
    setSelectedSources((prev) => prev.includes(sourceId) ? prev.filter((id) => id !== sourceId) : [...prev, sourceId]);
  const agentBrowser = browserSection(browser.data, changeBrowser.isPending, browser.error, changeBrowser.mutate, t, {
    selectedIds: selectedSources,
    toggle: toggleSource,
  });
  const { data: mcpStatus } = useQuery({ queryKey: ["mcp-status"], queryFn: () => api.mcpStatus(), refetchInterval: 5_000 });
  const voiceShortcutQuery = useQuery({
    queryKey: ["voice-shortcut"],
    queryFn: () => api.voiceShortcut(),
    retry: false,
    enabled: tab === "browser",
  });
  const screenPermsQuery = useQuery({
    queryKey: ["screen-permissions"],
    queryFn: () => api.screenPermissions(),
    retry: false,
    enabled: tab === "browser",
  });
  const version = deskVersion;
  if (!layout) return null;

  const actions = {
    patchLayout: async (patch: Partial<Layout>) => {
      await updateLayout(patch);
      if ("mcpEnabled" in patch || "mcpDailyLimit" in patch) {
        await qc.invalidateQueries({ queryKey: ["mcp-status"] });
      }
    },
    setFnTalk: async (on: boolean) => {
      const res = await api.voiceSetShortcut(on ? "Fn" : "off");
      qc.setQueryData(["voice-shortcut"], res);
      return res;
    },
    toggleDropdown: async (on: boolean) => {
      await updateLayout({ dropdown: on });
      await api.dropdownApply();
    },
    setKey: async (id: string, combo: string | null) => {
      const prevKeys = { ...layout.keys };
      const keys = { ...layout.keys };
      if (combo === null) delete keys[id];
      else keys[id] = combo;
      // These two work from any application, so the core has to register them first.
      const register = id === "dropdown" ? api.dropdownApply : id === "freefall" ? api.freefallShortcut : null;
      try {
        await register?.(keys);
      } catch (err) {
        toast(String(err));
        throw err;
      }
      try {
        await updateLayout({ keys });
      } catch (err) {
        void register?.(prevKeys).catch(() => {});
        toast(String(err));
        throw err;
      }
    },
    setAutostart: (path: string, on: boolean) =>
      updateLayout({ autostart: on ? [...new Set([...layout.autostart, path])] : layout.autostart.filter((p) => p !== path) }),
    addFolder: async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      const back = unhideProject(layout, picked);
      if (back || !layout.extraFolders.includes(picked)) {
        await updateLayout({ ...back, extraFolders: [...new Set([...layout.extraFolders, picked])] });
        await qc.invalidateQueries({ queryKey: ["projects"] });
      }
    },
    removeFolder: (path: string) => updateLayout({ extraFolders: layout.extraFolders.filter((f) => f !== path) }),
    revokeCoffee: async () => {
      await api.coffeeRestore();
      await qc.invalidateQueries({ queryKey: ["coffee"] });
    },
    checkUpdate: () => api.updateCheck(),
    installUpdate: (v: string) => api.updateInstall(v),
    copy: (text: string) => {
      if (!navigator.clipboard?.writeText) {
        return Promise.reject(new Error("Clipboard unavailable"));
      }
      return navigator.clipboard.writeText(text);
    },
    copyBrowserPrompt: async (text: string) => {
      try {
        if (isTauriRuntime()) {
          const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
          await writeText(text);
          toast(t("opt.browser.copied"));
        } else {
          await navigator.clipboard.writeText(text);
        }
      } catch (error) { toast(String(error)); }
    },
    listSessions: () => api.listSessions(),
    openExternal: (url: string) => void api.openExternal(url, layout.browser),
  };
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  return (
    <DcView
      template={optionsTemplate}
      logic={OptionsLogic}
      props={{
        tab, layout, keys: layout.keys, agents, projects, sessions, hiddenSessions, coffee, mcpStatus,
        voiceShortcut: voiceShortcutQuery.data ?? null,
        voiceShortcutError: voiceShortcutQuery.error ? String(voiceShortcutQuery.error) : "",
        screenPerms: screenPermsQuery.data ?? null,
        screenPermsError: screenPermsQuery.error ? String(screenPermsQuery.error) : "",
        version, isDev, supportDir, tmuxSocket, actions, go, toast, tr, agentBrowser,
      }}
      tr={tr}
    />
  );
}
