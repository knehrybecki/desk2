import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { useT } from "@/state/prefs";
import { useOnboardingStatus } from "@/state/onboarding";
import { onboardingApi } from "@/lib/onboardingApi";
import { applyOnboardingPreferences } from "@/lib/onboardingPreferences";
import { ONBOARDING_QUERY, ONBOARDING_STEPS, onboardingCoreAgents, onboardingProgress, type OnboardingSettings, type OnboardingSnapshot, type OnboardingPatch, type PermissionName } from "@/lib/onboarding";
import { WINDOW_THEMES } from "@/lib/windowThemes";
import { Switch } from "@/components/ui/switch";
import { ReverbDownloadPanel } from "@/components/ReverbDownloadPanel";
import { PhoneApps } from "@/components/PhoneApps";
import { WindowThemePreview } from "@/components/WindowThemePreview";
import type { RemotePairing } from "@desk2/protocol";
import { qrFor } from "./remoteModel";
import "./onboarding.css";

export function OnboardingView() {
  const query = useOnboardingStatus();
  const t = useT();
  if (!query.data) return <section className="onboard scr stage-bg" aria-label={t("onboard.title")}>
    <p role={query.isError ? "alert" : "status"}>{t(query.isError ? "onboard.loadError" : "onboard.loading")}</p>
    {query.isError && <button className="btn-ghost" onClick={() => void query.refetch()}>{t("onboard.refresh")}</button>}
  </section>;
  return <OnboardingWizard snapshot={query.data} refresh={async () => { await query.refetch(); }} />;
}

/** Injectable snapshot keeps all rendering tests separate from native permissions and account data. */
export function OnboardingWizard({ snapshot, refresh }: { snapshot: OnboardingSnapshot; refresh: () => Promise<void> }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const progress = onboardingProgress(snapshot);
  const [index, setIndex] = useState(() => Math.max(0, progress.steps.findIndex(s => !s.done)));
  const [draft, setDraft] = useState<OnboardingSettings>(() => ({
    ...snapshot.state, ownerName: snapshot.state.ownerName || snapshot.systemName || "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [showAllAgents, setShowAllAgents] = useState(false);
  const claimed = useRef(false);
  const promptedPermissions = useRef(false);
  const step = ONBOARDING_STEPS[index];
  const native = isTauriRuntime();
  const patchDraft = (patch: OnboardingPatch) => setDraft(value => ({ ...value, ...patch }));

  useEffect(() => {
    if (snapshot.state.shown || claimed.current) return;
    claimed.current = true;
    void onboardingApi.markShown().then(state => qc.setQueryData<OnboardingSnapshot>(ONBOARDING_QUERY, old => old ? { ...old, state } : old)).catch(e => {
      claimed.current = false; setError(String(e));
    });
  }, [qc, snapshot.state.shown]);

  useEffect(() => {
    const focus = () => void refresh().catch(e => setError(String(e)));
    window.addEventListener("focus", focus);
    const timer = step === "phone" ? window.setInterval(() => { setNow(Math.floor(Date.now() / 1000)); focus(); }, 2000) : undefined;
    return () => { window.removeEventListener("focus", focus); if (timer !== undefined) clearInterval(timer); };
  }, [refresh, step]);

  // Ask macOS directly for unasked permissions when entering the Permissions step.
  useEffect(() => {
    if (step !== "permissions" || !native || snapshot.platform !== "macos" || promptedPermissions.current) return;
    const unasked = (["microphone", "camera"] as PermissionName[]).filter(p => snapshot.permissions[p] === "notDetermined");
    if (!unasked.length) return;
    promptedPermissions.current = true;
    void (async () => {
      for (const perm of unasked) {
        await onboardingApi.openPermission(perm).catch(() => {});
      }
      await refresh().catch(() => {});
    })();
  }, [step, native, snapshot.platform, snapshot.permissions, refresh]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }

  async function save(patch: OnboardingPatch) {
    const state = await onboardingApi.save(patch);
    setDraft(state);
    applyOnboardingPreferences(state, Object.keys(patch) as (keyof OnboardingSettings)[]);
    await qc.invalidateQueries({ queryKey: ["bootstrap"] });
    await refresh();
    return state;
  }

  async function next() {
    const patch: OnboardingPatch = step === "owner" ? { ownerName: draft.ownerName }
      : step === "agents" ? { agent: draft.agent }
      : step === "permissions" ? { permissionsReviewed: true }
      : step === "features" ? { voiceEnabled: draft.voiceEnabled ?? false, gesturesEnabled: draft.gesturesEnabled ?? false }
      : step === "theme" ? { windowTheme: draft.windowTheme || "obsidian" }
      : step === "phone" ? { phone: snapshot.paired ? "done" : "skipped" }
      : draft.legacy === "done" ? {} : { legacy: "skipped" };
    await save(patch);
    if (index < ONBOARDING_STEPS.length - 1) setIndex(index + 1);
    else void navigate({ to: "/" });
  }

  const installedAgents = snapshot.agents.filter(a => a.installed);
  const { primary: coreAgents, extraCount } = onboardingCoreAgents(installedAgents, draft.agent);
  const visibleAgents = showAllAgents ? installedAgents : coreAgents;
  const accounts = snapshot.accounts.filter(a => a.agent === draft.agent);
  const ready = step === "owner" ? Boolean(draft.ownerName.trim())
    : step === "agents" ? snapshot.agents.some(a => a.id === draft.agent && a.installed)
    : step === "phone" ? snapshot.paired : true;
  const qr = pairing && pairing.expiresAt > now ? qrFor(pairing.payload) : null;
  const permissionList = Object.keys(snapshot.permissions) as PermissionName[];
  // Full disk access is the owner's own choice, never part of "ask for all".
  const missingPermissions = permissionList.filter(p => p !== "fullDisk" && snapshot.permissions[p] !== "granted" && snapshot.permissions[p] !== "unsupported");

  return <section className="onboard scr stage-bg" aria-label={t("onboard.title")}>
    <header className="onboard-head">
      <div><h1 className="hero-title">{t("onboard.title")}</h1><p className="muted">{t("onboard.intro")}</p></div>
      <button className="btn-ghost" disabled={busy} onClick={() => void navigate({ to: "/" })}>{t("onboard.later")}</button>
    </header>
    {!native && <p className="muted" role="note">{t("onboard.preview")}</p>}
    <div className="onboard-layout">
      <nav className="onboard-steps" aria-label={t("onboard.title")}>
        {progress.steps.map((item, n) => <button key={item.id} className="nav-btn" aria-current={index === n ? "step" : undefined} disabled={busy} onClick={() => setIndex(n)}>
          <span className="onboard-number" data-done={item.done}>{item.done ? "✓" : n + 1}</span><span>{t(`onboard.${item.id}`)}</span>
        </button>)}
        <p className="muted">{t("onboard.progress", { done: progress.done, total: progress.steps.length })}</p>
      </nav>
      <div className="onboard-card glass">
        <h2 className="section">{t(`onboard.${step}`)}</h2>
        {error && <p className="onboard-error" role="alert">{error}</p>}
        <fieldset disabled={busy}>
          {step === "owner" && <div className="stack">
            <label htmlFor="onboarding-name">{t("onboard.owner")}</label>
            <input id="onboarding-name" className="field" value={draft.ownerName} maxLength={80} autoComplete="given-name" onChange={e => patchDraft({ ownerName: e.target.value })} />
            <p className="muted">{t("onboard.nameHint")}</p>
          </div>}
          {step === "agents" && <div className="stack">
            <div className="onboard-lead">
              <strong>{t("onboard.defaultAgent")}</strong>
              <p className="muted">{t("onboard.agentHint")}</p>
            </div>
            <div className="onboard-agent-grid" role="radiogroup" aria-label={t("onboard.agents")}>
              {visibleAgents.map(agent => {
                const selected = draft.agent === agent.id;
                const title = agent.id === "shell" ? t("onboard.terminal") : (agent.name || agent.id);
                return <div key={agent.id} className="onboard-agent-tile" data-installed={agent.installed} data-selected={selected}>
                  <button
                    type="button"
                    className="onboard-agent-btn"
                    role="radio"
                    aria-checked={selected}
                    disabled={!agent.installed}
                    onClick={() => patchDraft({ agent: agent.id })}
                  >
                    <span className="onboard-agent-top">
                      <strong className="onboard-agent-name">{title}</strong>
                      <span className="onboard-agent-check" aria-hidden="true">{selected ? "✓" : ""}</span>
                    </span>
                    <span className="onboard-agent-meta">
                      <span className="badge badge--emerald">
                        <span className="dot dot--emerald" aria-hidden="true" />
                        {t("onboard.installed")}
                      </span>
                      {agent.id !== "shell" && <code className="onboard-agent-cmd">{agent.command || agent.id}</code>}
                    </span>
                  </button>
                </div>;
              })}
            </div>
            {extraCount > 0 && <div>
              <button type="button" className="btn-ghost btn-sm" onClick={() => setShowAllAgents(v => !v)}>
                {showAllAgents ? t("onboard.fewerAgents") : t("onboard.moreAgents", { count: extraCount })}
              </button>
            </div>}
            <p className="muted">{t("onboard.accountHint")}</p>
            {accounts.length ? accounts.map(account => <div className="onboard-account" key={account.id}>
              <div className="onboard-account-head">
                <strong>{account.name}</strong>
                <span className={account.present ? "badge badge--emerald" : "badge badge--amber"}>
                  <span className={account.present ? "dot dot--emerald" : "dot dot--amber"} aria-hidden="true" />
                  {t(account.present ? "onboard.accountPresent" : "onboard.accountMissing")}
                </span>
              </div>
              <code>{account.loginHint}</code>
            </div>) : <p className="muted">{t("onboard.noAccounts")}</p>}
            <div className="row wrap"><button className="btn-ghost" type="button" onClick={() => void run(refresh)}>{t("onboard.refresh")}</button><button className="btn-ghost" type="button" onClick={() => void navigate({ to: "/accounts" })}>{t("onboard.accountsOpen")}</button></div>
          </div>}
          {step === "permissions" && <div className="stack">
            <p className="muted">{t("onboard.permissionHint")}</p>
            {snapshot.platform !== "macos" && <p className="muted">{t("onboard.permissionOther")}</p>}
            {permissionList.map(permission => {
              const status = snapshot.permissions[permission];
              const optional = permission === "fullDisk" && status === "denied";
              const badgeClass = status === "granted" ? "badge badge--emerald" : optional ? "badge" : status === "denied" ? "badge badge--rose" : "badge badge--amber";
              const dotClass = status === "granted" ? "dot dot--emerald" : optional ? "dot" : status === "denied" ? "dot dot--rose" : "dot dot--amber";
              const actionLabel = status === "denied" || status === "restricted" ? t("onboard.openPermission") : t("onboard.requestPermission");
              return <div className="onboard-permission" key={permission}>
                <div>
                  <strong>{t(`onboard.${permission}`)}</strong>
                  <span className={badgeClass}><span className={dotClass} aria-hidden="true" />{t(optional ? "onboard.optional" : `onboard.${status}`)}</span>
                  {permission === "fullDisk" && <p className="muted">{t("onboard.fullDiskHint")}</p>}
                </div>
                {status !== "granted" && <button type="button" className="btn-ghost" disabled={!native || snapshot.platform !== "macos"} onClick={() => void run(async () => { await onboardingApi.openPermission(permission); await refresh(); })}>{actionLabel}</button>}
              </div>;
            })}
            <div className="row wrap">
              {missingPermissions.length > 0 && <button type="button" className="btn-ghost" disabled={!native || snapshot.platform !== "macos"} onClick={() => void run(async () => { for (const permission of missingPermissions) { await onboardingApi.openPermission(permission); } await refresh(); })}>{t("onboard.requestAllPermissions")}</button>}
              <button type="button" className="btn-ghost" onClick={() => void run(refresh)}>{t("onboard.refresh")}</button>
            </div>
          </div>}
          {step === "features" && <div className="stack">
            <p className="muted">{t("onboard.featureHint")}</p>
            <div className="onboard-permission"><div><strong>{t("onboard.voice")}</strong><p className="muted">{t("onboard.voiceHint")}</p></div><Switch label={t("onboard.voice")} checked={draft.voiceEnabled === true} onChange={value => patchDraft({ voiceEnabled: value })} /></div>
            {draft.voiceEnabled === true && native && <ReverbDownloadPanel />}
            <div className="onboard-permission"><div><strong>{t("onboard.gestures")}</strong><p className="muted">{t("onboard.gesturesHint")}</p></div><Switch label={t("onboard.gestures")} checked={draft.gesturesEnabled === true} onChange={value => patchDraft({ gesturesEnabled: value })} /></div>
          </div>}
          {step === "theme" && <div className="stack">
            <p className="muted">{t("onboard.themeHint")}</p>
            <div className="opt-themes onboard-themes stagger" role="radiogroup" aria-label={t("onboard.theme")}>{WINDOW_THEMES.map(theme => {
              const selected = (draft.windowTheme || "obsidian") === theme.id;
              return (
                <button key={theme.id} type="button" className="opt-choice lift" role="radio" aria-checked={selected} onClick={() => patchDraft({ windowTheme: theme.id })}>
                  <WindowThemePreview theme={theme} selected={selected} />
                </button>
              );
            })}</div>
          </div>}
          {step === "phone" && <div className="stack">
            <p className="muted">{t("onboard.phoneHint")}</p>
            <PhoneApps />
            <strong role="status">{t(snapshot.paired ? "onboard.paired" : "onboard.notPaired")}</strong>
            {qr && <svg className="onboard-qr" viewBox={qr.view} role="img" aria-label={t("onboard.qrLabel")}><path d={qr.path} /></svg>}
            {pairing && !qr && <p role="status">{t("onboard.expiredQr")}</p>}
            <button type="button" className="btn-ghost" disabled={!native} onClick={() => void run(async () => { await api.remoteStart(); setPairing(await api.remotePairing()); setNow(Math.floor(Date.now() / 1000)); })}>{t("onboard.makeQr")}</button>
            {!snapshot.paired && <button type="button" className="btn-ghost" onClick={() => void run(async () => { await save({ phone: "skipped" }); setIndex(index + 1); })}>{t("onboard.skipPhone")}</button>}
          </div>}
          {step === "legacy" && <div className="stack">
            <p className="muted">{t("onboard.legacyHint")}</p>
            <strong>{t(draft.legacy === "done" ? "onboard.legacyImported" : snapshot.legacy === "available" ? "onboard.legacyFound" : "onboard.legacyMissing")}</strong>
            {snapshot.legacy === "available" && draft.legacy !== "done" && <button type="button" className="btn-ghost" disabled={!native} onClick={() => void run(async () => {
              const saved = await onboardingApi.importLegacy(); setDraft(saved);
              await qc.invalidateQueries({ queryKey: ["bootstrap"] }); await refresh();
            })}>{t("onboard.import")}</button>}
          </div>}
        </fieldset>
        <footer className="onboard-footer">
          <button type="button" className="btn-ghost" disabled={busy || index === 0} onClick={() => setIndex(index - 1)}>{t("onboard.back")}</button>
          <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => void run(next)}>{busy ? t("onboard.saving") : step === "legacy" ? t("onboard.finish") : t("onboard.next")}</button>
        </footer>
      </div>
    </div>
  </section>;
}
