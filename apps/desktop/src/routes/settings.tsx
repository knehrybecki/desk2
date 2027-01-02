import type { UpdateProgress } from "@/lib/updateProgress";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { isDropPathSupported } from "@/lib/dropPath";
import type { Layout } from "@desk2/protocol";
import { THEMES as TERMINAL_THEMES, themeById } from "@/lib/themes";
import { WINDOW_THEMES, windowThemeById } from "@/lib/windowThemes";
import { displayCombo } from "@/lib/keys";
import { fmtHint, isMac } from "@/lib/platform";
import {
  CALL_VOICE_STATUS_KEY,
  CALL_VOICE_TIMINGS_KEY,
  callVoiceOptions,
  callVoiceStatusLine,
  callVoiceTimingsLine,
  normalizeCallVoiceChoice,
  normalizeCallVoiceConsent,
  patchForCallVoiceChoice,
  patchForRevokeCallVoiceConsent,
  type CallVoiceChoice,
} from "@/lib/callVoice";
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
import { BrowserComputerSection } from "./BrowserComputerSection";
import { ReverbNonCommercialBanner, ReverbNonCommercialNotice } from "@/components/ReverbNonCommercialBanner";
import { Zonos3DownloadPanel } from "@/components/Zonos3DownloadPanel";
import optionsTemplate from "./dc/options.tpl.html?raw";
import { OPTION_GROUPS as GROUPS, linkedTab, type OptionTab as Tab } from "@/lib/optionTabs";
import { findSettings, groupOf, linkedRow, SETTING_ROWS, settingElement, settingName, settingTitle, type SettingRow } from "@/lib/settingsIndex";
import { parseFeatureFilter } from "@/lib/featureCatalog";
import {
  CLICK_APPROVAL_OPTIONS,
  CLICK_GROUNDER_OPTIONS,
  CLICK_MODEL_OPTIONS,
  MIC_MODE_OPTIONS,
  TTS_MODE_OPTIONS,
  ZONOS3_VOICE_OPTIONS,
  normalizeZonos3Voice,
  rememberLocalClickModel,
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
  type Zonos3VoiceId,
} from "@/lib/voiceDefaults";
import { DesignSkillsSection } from "./DesignSkillsSection";
import { FeaturesCatalogSection } from "./FeaturesCatalogSection";
import { FirstStepsSection } from "./FirstStepsSection";
import { LocalWorkerSection } from "./LocalWorkerSection";
import { NoticesSection } from "./NoticesSection";
import { WorktreeDiskSection } from "./WorktreeDiskSection";
import { HeatSettings } from "@/components/HeatSettings";
import { SmoothSettings } from "@/components/SmoothSettings";
import { LiveLookPicker } from "@/components/LiveLookPicker";
import { DictationSettingsCard } from "@/components/DictationSettingsCard";
import { formatModelSize, localSttStatusLine, normalizeSpeechLanguage, SPEECH_LANGUAGE_OPTIONS, type SpeechLanguage } from "./glosModel";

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

/** How long the setting that a search or a link led to stays marked. */
const MARKED_MS = 2600;
/** A section may still be reading what it shows. */
const LOOKS = 12;

/** Goes to the row of a setting on the open section and marks it; without the row the section starts from its top. */
function useJump(panel: RefObject<HTMLElement | null>, wanted: { name: string } | null) {
  useEffect(() => {
    if (!wanted) return;
    let timer = 0;
    let marked: HTMLElement | null = null;
    const unmark = () => marked?.removeAttribute("data-hi");
    const look = (left: number) => {
      const el = panel.current && settingElement(panel.current, wanted.name);
      if (!el) {
        if (left) timer = window.setTimeout(() => look(left - 1), 100);
        return;
      }
      marked = el;
      el.setAttribute("data-hi", "");
      el.scrollIntoView?.({ block: "center" });
      // The next Tab goes on from here.
      if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
      el.focus({ preventScroll: true });
      timer = window.setTimeout(unmark, MARKED_MS);
    };
    look(LOOKS);
    return () => {
      window.clearTimeout(timer);
      unmark();
    };
  }, [panel, wanted]);
}

export function SettingsView() {
  const t = useT();
  const tr = useTr();
  const { lang, windowTheme, term, autocorrect, reduceMotion } = usePrefs();
  const { version, isDev, layout } = useDesk();
  const location = useRouterState({ select: (s) => s.location });
  const say = (name: string) => settingName(name, t, tr);
  const [tab, setTab] = useState<Tab>(linkedTab(location.search) ?? "general");
  const [search, setSearch] = useState("");
  const [jump, setJump] = useState<{ name: string } | null>(null);
  const main = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const open = (next: Tab, name?: string) => {
    setTab(next);
    setSearch("");
    setJump(name ? { name: say(name) } : null);
  };
  /** A whole section starts from its top. */
  const openRow = (r: SettingRow) => open(r.tab, r.name === `opt.t.${r.tab}` ? undefined : r.name);
  // A new location comes with every link, also one to the address that is open already.
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const linked = linkedTab(location.search);
    const row = linkedRow(location.search);
    if (linked) openRef.current(linked, row?.tab === linked ? row.name : undefined);
  }, [location]);
  useJump(main, jump);

  const openSetting = (nextTab: Tab, rowId?: string) => {
    const match = rowId ? SETTING_ROWS.find((r) => r.tab === nextTab && r.id === rowId) : undefined;
    open(nextTab, match?.name);
  };
  const featureFilter = parseFeatureFilter(location.search);

  const query = search.trim();
  const found = findSettings(query, say);
  const onOff = (on: boolean) => t(on ? "opt.on" : "opt.off");
  /** What is set now, for the settings that say it in a word. */
  const values: Record<string, string | undefined> = {
    language: LANGS.find((l) => l.id === lang)?.label,
    theme: tr(windowThemeById(windowTheme).name),
    "terminal-theme": themeById(term).name,
    font: `${layout?.fontSize ?? 13} px`,
    autocorrect: onOff(autocorrect),
    "reduce-motion": onOff(reduceMotion),
    "status-bar": onOff(layout?.statusBar !== false),
    place: onOff(layout?.autoLayout ?? true),
    "window-place": onOff(layout?.winPlace ?? true),
    tmux: onOff(layout?.tmuxMenu ?? false),
    lenses: onOff(layout?.lenses ?? true),
    dropdown: onOff(!!layout?.dropdown),
    "dropdown-on": onOff(!!layout?.dropdown),
    mcp: onOff(layout?.mcpEnabled !== false),
    updates: version || undefined,
  };

  return (
    <div className="scr stage-bg desk-options" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="opt-rail glass stack">
        <div className="between opt-rail-head" style={{ padding: "0 8px" }}>
          <span className="title">{t("opt.title")}</span>
          <Kbd chord="⌘O" />
        </div>
        <div className="opt-search-wrap">
          <svg className="opt-search-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M16 16l5 5" /></svg>
          <input
            ref={box}
            type="search"
            className="opt-search" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false}
            aria-label={tr("Szukaj ustawień")}
            placeholder={tr("Szukaj ustawień…")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && found[0]) {
                e.preventDefault();
                openRow(found[0]);
              } else if (e.key === "Escape" && search) {
                e.preventDefault();
                e.stopPropagation();
                setSearch("");
              }
            }}
          />
          {search && (
            <button type="button" className="icon-btn opt-search-x" aria-label={tr("Wyczyść szukanie")} title={tr("Wyczyść szukanie")} onClick={() => { setSearch(""); box.current?.focus(); }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
            </button>
          )}
        </div>
        <nav aria-label={t("opt.categories")}>
          {GROUPS.map((g) => (
            <div key={g.name} role="group" aria-label={t(g.name)}>
              <div className="overline">{t(g.name)}</div>
              {g.items.map(([id, icon]) => {
                const on = !query && tab === id;
                return (
                  <button key={id} type="button" className="nav-btn" aria-pressed={on} data-active={on} onClick={() => open(id)}>
                    <span>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
                      {t(`opt.t.${id}` as MessageKey)}
                    </span>
                    {on && <span className="dot dot--accent" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="row muted" style={{ marginTop: "auto", padding: "28px 10px 0" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="3" /><path d="m6 9 3 3-3 3m6 0h5" /></svg>
          {isDev ? "Desk Dev" : "Desk"}{version ? <> <span className="mono">{version}</span></> : null}
        </div>
      </aside>
      <div className="opt-main" ref={main}>
        {query ? (
          <section className="opt-panel" aria-label={tr("Wyniki szukania")}>
            <div className="page opt-found">
              <h1 className="opt-found-title" role="status">{tr("Wyniki dla „{q}”").replace("{q}", () => query)} <span className="mono muted">{found.length}</span></h1>
              {found.map((r) => {
                const group = t(groupOf(r.tab));
                const section = t(`opt.t.${r.tab}` as MessageKey);
                const title = settingTitle(say(r.name));
                return (
                  <button key={`${r.tab}/${r.id}`} type="button" className="opt-hit" onClick={() => openRow(r)}>
                    <span><b>{title}</b><small>{title === section ? group : `${group} · ${section}`}</small></span>
                    {values[r.id] && <span className="opt-hit-now">{values[r.id]}</span>}
                  </button>
                );
              })}
              {!found.length && <p className="muted">{tr("Brak pasujących ustawień. Spróbuj: motyw, kawa, skróty, powiadomienia.")}</p>}
            </div>
          </section>
        ) : tab === "general" ? <General lang={lang} windowTheme={windowTheme} term={term} /> : tab === "features" ? (
          <FeaturesCatalogSection initialFilter={featureFilter} onOpenSetting={openSetting} />
        ) : (
          <div className="opt-panel">
            {tab === "browser" ? <BrowserComputerSection /> : tab === "notices" ? <NoticesSection /> : tab === "smooth" ? <SmoothSettings /> : tab === "coffee" ? <HeatSettings /> : tab === "onboarding" ? <FirstStepsSection /> : <OtherSections tab={tab} />}
            {tab === "chat" && <div className="page" style={{ paddingTop: 0 }}><VoiceAndDictationSettings /></div>}
            {tab === "agents" && <div className="page" style={{ paddingTop: 0 }}><DesignSkillsSection /><LocalWorkerSection /></div>}
            {tab === "projects" && <div className="page" style={{ paddingTop: 0 }}><WorktreeDiskSection /></div>}
          </div>
        )}
      </div>
    </div>
  );
}

function VoiceAndDictationSettings() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { layout, updateLayout } = useDesk();
  const mac = isMac();
  const speechLang = normalizeSpeechLanguage(layout?.speechLanguage);
  const { data: voiceModels } = useQuery({
    queryKey: ["voice-models"],
    queryFn: () => api.voiceModelStatus(),
    refetchInterval: 2500,
    retry: false,
  });
  const { data: grounderStatus } = useQuery({
    queryKey: ["local-grounder"],
    queryFn: () => api.localGrounderStatus(),
    staleTime: 12_000,
    retry: false,
    enabled: typeof api.localGrounderStatus === "function",
  });
  useEffect(() => rememberLocalClickModel(grounderStatus), [grounderStatus]);
  const tinyPlModel = voiceModels?.models.find((m) => m.id === "tinyasr");
  const tinyEnModel = voiceModels?.models.find((m) => m.id === "tinyasr-en");
  const selectedTinyModel = speechLang === "en" ? tinyEnModel : tinyPlModel;
  const tinyHelperMissing = voiceModels?.stt?.helperAvailable === false;
  const legacyBytes = voiceModels?.legacyModelsBytes ?? 0;
  const pickSpeechLanguage = (next: SpeechLanguage) => {
    void updateLayout({ speechLanguage: next })
      .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
      .catch((e) => toast(String(e)));
  };
  const downloadTinyPack = (modelId: "tinyasr" | "tinyasr-en") => {
    void api.voiceModelDownload(modelId)
      .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
      .catch((e) => toast(String(e)));
  };
  const removeLegacyModels = () => {
    void api.voiceRemoveLegacyModels()
      .then((freed) => {
        void qc.invalidateQueries({ queryKey: ["voice-models"] });
        toast(tr("Usunięto stare modele (zwolniono {size}).").replace("{size}", formatModelSize(freed)));
      })
      .catch((e) => toast(String(e)));
  };
  const callVoice = normalizeCallVoiceChoice(layout?.callVoice);
  const callVoiceConsent = normalizeCallVoiceConsent(layout?.callVoiceConsent);
  const { data: callVoiceStatus } = useQuery({
    queryKey: [...CALL_VOICE_STATUS_KEY, callVoice, callVoiceConsent],
    queryFn: () => api.callVoiceStatus(false),
    staleTime: 60_000,
    retry: false,
  });
  const { data: callVoiceTimings } = useQuery({
    queryKey: CALL_VOICE_TIMINGS_KEY,
    queryFn: () => api.callVoiceTimings(),
    staleTime: 30_000,
    retry: false,
  });
  const callTimingsLine = callVoiceTimingsLine(callVoiceTimings, tr);
  const botConsents = layout?.botCallOpenai ?? [];
  const { data: bots } = useQuery({
    queryKey: ["automations"],
    queryFn: api.automationsList,
    enabled: botConsents.length > 0,
  });
  const pickCallVoice = (next: CallVoiceChoice) => {
    void updateLayout(patchForCallVoiceChoice(next, callVoiceConsent))
      .then(() => qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY }));
  };
  const revokeCallVoiceConsent = () => {
    void updateLayout(patchForRevokeCallVoiceConsent(callVoice))
      .then(() => qc.invalidateQueries({ queryKey: CALL_VOICE_STATUS_KEY }));
  };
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
    zonos3Voice,
    setZonos3Voice,
  } = useVoiceDefaults();
  const activeZonos3Voice = normalizeZonos3Voice(layout?.ttsVoice || zonos3Voice);
  const zonos3Model = voiceModels?.models.find((m) => m.id === "zonos3");
  const pickTtsMode = (next: TtsOutputMode) => {
    setTtsMode(next);
    void updateLayout({ ttsEngine: next })
      .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
      .catch((e) => toast(String(e)));
  };
  const pickZonos3Voice = (next: Zonos3VoiceId) => {
    setZonos3Voice(next);
    void updateLayout({ ttsVoice: next })
      .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
      .catch((e) => toast(String(e)));
  };
  const liveModel = useLiveModel();
  const marked = <T extends string>(o: { id: T; label: string; recommended?: true; nonCommercial?: true }) => ({
    id: o.id,
    label: o.recommended
      ? `${o.label} (${tr("zalecane")})`
      : o.nonCommercial
        ? `${o.label} (${tr("tylko niekomercyjnie")})`
        : o.label,
  });

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="surface card stack" style={{ gap: 12 }}>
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
                className="surface"
                aria-pressed={active}
                onClick={() => applyPreset(p.id)}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 8,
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
                  <span className="badge" style={{ fontSize: 11 }}>{tr(p.badge)}</span>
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
            onChange={(v) => {
              const next = v as ClickApprovalMode;
              setClickApproval(next);
              void updateLayout({ clickApproval: next }).catch((e) => toast(String(e)));
            }}
            options={CLICK_APPROVAL_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
          />
        </div>

        <div className="stack" style={{ gap: 8 }}>
          <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
            <div>
              <span>{tr("4. Głos wyjściowy (TTS)")}</span>
              <span className="opt-hint">{tr(TTS_MODE_OPTIONS.find((o) => o.id === ttsMode)?.hint ?? "")}</span>
            </div>
            <Seg
              label={tr("Silnik głosu wyjściowego")}
              value={ttsMode}
              onChange={(v) => pickTtsMode(v as TtsOutputMode)}
              options={TTS_MODE_OPTIONS.map(marked)}
            />
          </div>
          {ttsMode === "reverb" && <ReverbNonCommercialNotice />}
          <ReverbNonCommercialBanner
            ttsMode={ttsMode}
            activeEngine={voiceModels?.tts?.engine}
            onSwitchToZonos3={() => {
              pickTtsMode("zonos3");
              pickZonos3Voice("piotr");
              if (zonos3Model?.state !== "ready") {
                void api.voiceModelDownload("zonos3")
                  .then(() => qc.invalidateQueries({ queryKey: ["voice-models"] }))
                  .catch((e) => toast(String(e)));
              }
            }}
          />
        </div>

        {(ttsMode === "auto" || ttsMode === "zonos3") && (
          <div className="stack" style={{ gap: 12 }}>
            <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
              <div>
                <span>{tr("4a. Głos ZONOS3-Mini")}</span>
                <span className="opt-hint">
                  {tr(ZONOS3_VOICE_OPTIONS.find((o) => o.id === activeZonos3Voice)?.hint ?? "")}
                </span>
              </div>
              <Seg
                label={tr("Wybór głosu ZONOS3-Mini")}
                value={activeZonos3Voice}
                onChange={(v) => pickZonos3Voice(v as Zonos3VoiceId)}
                options={ZONOS3_VOICE_OPTIONS.map(marked)}
              />
            </div>
            {zonos3Model?.state !== "ready" && (
              <Zonos3DownloadPanel
                initial={zonos3Model}
                onReady={() => void qc.invalidateQueries({ queryKey: ["voice-models"] })}
              />
            )}
          </div>
        )}

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("4a. Lokalne rozpoznawanie mowy (TinyASR)")}</span>
            <span className="opt-hint" data-local-stt-status="">
              {localSttStatusLine(voiceModels, tr)}
            </span>
            <span className="opt-hint">
              {tr("Polski jest domyślny niezależnie od języka interfejsu i systemu. Pakiet angielski (34 MB) pobiera się dopiero po jego wyborze; angielskie słowa w polskim zdaniu (commit, branch, worktree) działają przez listę słów.")}
            </span>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <Seg
              label={tr("Język rozpoznawania mowy")}
              value={speechLang}
              onChange={(v) => pickSpeechLanguage(v as SpeechLanguage)}
              options={SPEECH_LANGUAGE_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
            />
            {!tinyHelperMissing && selectedTinyModel && selectedTinyModel.state !== "ready" && (
              selectedTinyModel.state === "downloading" ? (
                <span className="mono opt-hint">
                  {tr("Pobieranie TinyASR ({pct}%)…").replace("{pct}", String(Math.round(selectedTinyModel.progress)))}
                </span>
              ) : (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => downloadTinyPack(speechLang === "en" ? "tinyasr-en" : "tinyasr")}
                >
                  {tr(speechLang === "en" ? "Pobierz TinyASR English (34 MB)" : "Pobierz TinyASR Polski (34 MB)")}
                </button>
              )
            )}
          </div>
        </div>

        {legacyBytes > 0 && (
          <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
            <span className="opt-hint">
              {tr("Stare modele rozpoznawania mowy zajmują na dysku {size}. Możesz je bezpiecznie usunąć.").replace("{size}", formatModelSize(legacyBytes))}
            </span>
            <button type="button" className="btn-ghost btn-sm" onClick={removeLegacyModels}>
              {tr("Usuń stare modele")}
            </button>
          </div>
        )}

        <div className="between" style={{ gap: 12, flexWrap: "wrap" }}>
          <div>
            <span>{tr("Rozmowy z telefonu: kto słucha i mówi")}</span>
            <span className="opt-hint">
              {callVoice === "local"
                ? tr(mac ? "Dźwięk zostaje na tym Macu i nie trafia do OpenAI." : "Dźwięk zostaje na tym komputerze i nie trafia do OpenAI.")
                : tr("Dźwięk rozmowy idzie do OpenAI i zużywa limit Codexa.")}
            </span>
            <span className="opt-hint" data-call-voice-status="">
              {callVoiceStatusLine(callVoiceStatus, callVoice, callVoiceConsent, tr, mac)}
            </span>
            {callTimingsLine && (
              <span className="opt-hint" data-call-voice-timings="">
                {callTimingsLine}
              </span>
            )}
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <Seg
              label={tr("Kto słucha i mówi")}
              value={callVoice}
              onChange={(v) => pickCallVoice(v as CallVoiceChoice)}
              options={callVoiceOptions(tr, mac)}
            />
            {callVoiceConsent === "allow" && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={revokeCallVoiceConsent}
              >
                {tr("Cofnij zgodę")}
              </button>
            )}
          </div>
        </div>

        {botConsents.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <span>{tr("Zgody na OpenAI w rozmowach z botami")}</span>
            {botConsents.map((id) => (
              <div key={id} className="between">
                <span>{bots?.find((bot) => bot.id === id)?.name || id}</span>
                <button type="button" className="btn-ghost btn-sm" onClick={() => {
                  void updateLayout((current) => ({ botCallOpenai: current.botCallOpenai?.filter((bot) => bot !== id) ?? [] }));
                }}>{tr("Cofnij zgodę")}</button>
              </div>
            ))}
          </div>
        )}

        <div className="stack" style={{ gap: 8 }}>
          <div>
            <span>{tr("5. Wygląd rozmowy na żywo")}</span>
            <span className="opt-hint">{tr("Pokazuje się po „Hej Desk” i w każdej rozmowie głosowej. Najedź na obrazek, żeby zobaczyć ruch.")}</span>
          </div>
          <LiveLookPicker />
        </div>
      </div>

      <DictationSettingsCard voiceModels={voiceModels} />
    </div>
  );
}

function General({ lang, windowTheme, term }: { lang: Lang; windowTheme: string; term: string }) {
  const { autocorrect, reduceMotion } = usePrefs();
  const t = useT();
  const tr = useTr();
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

  const polishKey = displayCombo("polish", layout?.keys).replace("Spacja", tr("Spacja"));
  const promptAi = layout?.promptAi ?? { enabled: false, url: "", model: "" };
  const patchPrompt = (patch: Partial<typeof promptAi>) => void updateLayout({ promptAi: { ...promptAi, ...patch } });
  const [server, setServer] = useState(promptAi.url);
  const [model, setModel] = useState(promptAi.model);
  const [conf, setConf] = useState("");
  const [vpnError, setVpnError] = useState("");
  const [vpnRemoved, setVpnRemoved] = useState(false);
  useEffect(() => { setServer(promptAi.url); setModel(promptAi.model); }, [promptAi.url, promptAi.model]);

  const { data: vpnServer } = useQuery({ queryKey: ["prompt-ai-vpn"], queryFn: () => api.promptAiVpn() });
  const saveVpn = useMutation({
    mutationFn: (c: string) => api.setPromptAiVpn(c),
    onMutate: () => { setVpnError(""); setVpnRemoved(false); },
    onSuccess: (srv, c) => { qc.setQueryData(["prompt-ai-vpn"], srv); setConf(""); setVpnRemoved(!c); },
    onError: (e, c) => setVpnError(t(c ? "opt.vpnBad" : "opt.vpnStays").replace("{why}", () => (e instanceof Error ? e.message : String(e)))),
  });

  const font = layout?.fontSize ?? 13;
  const stepper = { down: t("opt.fontDown"), up: t("opt.fontUp"), input: t("opt.fontInput") };
  const autoPlace = layout?.autoLayout ?? true;
  const browserBrave = (layout?.browser ?? "auto") !== "system";

  const row = (label: React.ReactNode, control: React.ReactNode) => <div className="between"><span>{label}</span>{control}</div>;

  return (
    <section className="opt-panel" aria-label={t("opt.t.general")}>
      <div className="page">
        <h1 className="hero-title">{t("opt.t.general")}</h1>
        <div className="between">
          <div><h2 className="section">{t("gestures.option")}</h2><span className="opt-hint">{t("gestures.optionHint")}</span></div>
          <Switch checked={gestures.enabled} onChange={gestures.setEnabled} label={t("gestures.option")} />
        </div>
        <div className="between" style={{ borderBottom: "1px solid var(--hairline)", paddingBottom: 16}}>
          <div><h2 className="section">{t("opt.language")}</h2><span className="opt-hint">{t("opt.languageHint")}</span></div>
          <Seg label={t("opt.language")} value={lang} onChange={pickLang} options={LANGS.map((l) => ({ id: l.id, label: l.label }))} />
        </div>

        <div className="stack">
          <h2 className="section">{t("opt.windowTheme")}</h2>
          <div className="opt-themes" role="group" aria-label={t("opt.windowTheme")} style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>
            {WINDOW_THEMES.map((skin) => {
              const selected = windowTheme === skin.id;
              return (
                <button key={skin.id} type="button" className="opt-choice" aria-pressed={selected} onClick={() => setPrefs({ windowTheme: skin.id })}>
                  <WindowThemePreview theme={skin} selected={selected} />
                </button>
              );
            })}
          </div>
        </div>

        <div className="stack">
          <div className="between"><h2 className="section">{t("opt.terminalTheme")}</h2><span className="mono muted" aria-live="polite">{terminal.name}</span></div>
          <div className="opt-terms" role="group" aria-label={t("opt.terminalTheme")}>
            {TERMINAL_THEMES.map((sw) => {
              const selected = terminal.id === sw.id;
              return (
                <button key={sw.id} type="button" className="opt-choice" aria-label={sw.name} title={sw.name} aria-pressed={selected} onClick={() => pickTerm(sw.id)}>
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
          <div className="row mono" style={{ overflow: "auto", whiteSpace: "nowrap", background: "var(--terminal-bg)", color: "var(--terminal-fg)", padding: "12px 16px", borderRadius: 8, border: "1px solid var(--hairline)", fontSize: font, lineHeight: 1.5 }}>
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
            <div className="between">
              <div>{t("opt.reduceMotion")}<span className="opt-hint">{t("opt.reduceMotionHint")}</span></div>
              <Switch label={t("opt.reduceMotion")} checked={reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} />
            </div>
            <div className="between">
              <div>{t("opt.autocorrect")}<span className="opt-hint">{fmtHint(t("opt.autocorrectHint"))}</span></div>
              <Switch label={t("opt.autocorrect")} checked={autocorrect} onChange={(v) => { if (!v) forgetKeptWords(); setPrefs({ autocorrect: v }); }} />
            </div>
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
          <h2 className="section">{t("opt.polishTitle")}{polishKey && ` (${polishKey})`}</h2>
          <div className="surface card stack" style={{ gap: 16 }}>
            {row(t("opt.polish"), <Switch label={t("opt.polish")} checked={promptAi.enabled} onChange={(v) => patchPrompt({ enabled: v })} />)}
            <div className="opt-fields">
              <label className="lbl">{t("opt.server")}<input className="field mono" type="url" value={server} spellCheck={false} onChange={(e) => setServer(e.target.value)} onBlur={() => patchPrompt({ url: server })} /></label>
              <label className="lbl">{t("opt.model")}<input className="field mono" value={model} spellCheck={false} placeholder={t("opt.modelPlaceholder")} onChange={(e) => setModel(e.target.value)} onBlur={() => patchPrompt({ model })} /></label>
            </div>
            <hr className="hr" />
            <label className="lbl">{t("opt.vpn")}<textarea className="field mono" rows={4} value={conf} spellCheck={false} placeholder={t("opt.vpnPlaceholder")} onChange={(e) => setConf(e.target.value)} /></label>
            {vpnError && <div role="alert" className="t-rose">{vpnError}</div>}
            <div className="between wrap">
              <div role="status">
                {vpnServer && <span className="row t-emerald"><span className="dot dot--emerald" />{t("opt.vpnSaved")} <span className="mono">{vpnServer}</span></span>}
                {vpnRemoved && !vpnServer && <span className="muted">{t("opt.vpnRemoved")}</span>}
              </div>
              <div className="row wrap">
                <button type="button" className="btn-ghost" disabled={!vpnServer} onClick={() => saveVpn.mutate("")}>{t("opt.vpnClear")}</button>
                <button type="button" className="btn-primary" onClick={() => { if (conf.trim()) saveVpn.mutate(conf); else setVpnError(t("opt.vpnError")); }}>{t("opt.vpnSave")}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The sections of Ustawienia without a component of their own: the mockup template (Opcje.dc.html) on the real backend. */
function OtherSections({ tab }: { tab: Tab }) {
  const tr = useTr();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { layout, projects, sessions, hiddenSessions, agents, version: deskVersion, isDev, supportDir, tmuxSocket, wayland, persistent: persistentSessions, updateLayout } = useDesk();
  const { data: mcpStatus } = useQuery({ queryKey: ["mcp-status"], queryFn: () => api.mcpStatus(), refetchInterval: 5_000 });
  const version = deskVersion;
  if (!layout) return null;

  const actions = {
    patchLayout: async (patch: Partial<Layout>) => {
      await updateLayout(patch);
      if ("mcpEnabled" in patch || "mcpDailyLimit" in patch) {
        await qc.invalidateQueries({ queryKey: ["mcp-status"] });
      }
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
    checkUpdate: () => api.updateCheck(),
    installUpdate: (v: string, onProgress?: (p: UpdateProgress) => void) => api.updateInstall(v, onProgress),
    copy: (text: string) => {
      if (!navigator.clipboard?.writeText) {
        return Promise.reject(new Error("Clipboard unavailable"));
      }
      return navigator.clipboard.writeText(text);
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
        tab, layout, keys: layout.keys, agents, projects, sessions, hiddenSessions, mcpStatus,
        version, isDev, supportDir, tmuxSocket, wayland, persistentSessions, actions, go, toast, tr,
      }}
      tr={tr}
    />
  );
}
