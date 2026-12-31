import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { useT } from "@/state/prefs";
import { useOnboardingStatus } from "@/state/onboarding";
import { onboardingApi } from "@/lib/onboardingApi";
import { applyOnboardingPreferences } from "@/lib/onboardingPreferences";
import { ONBOARDING_QUERY, onboardingCoreAgents, onboardingProgress, type OnboardingSettings, type OnboardingSnapshot, type OnboardingPatch, type PermissionName } from "@/lib/onboarding";
import { WINDOW_THEMES } from "@/lib/windowThemes";
import { AgentAvatar, Badge, Button, Input, Surface, Switch } from "@desk2/ui";
import { Check, CircleAlert } from "lucide-react";
import { Zonos3DownloadPanel } from "@/components/Zonos3DownloadPanel";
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
    {query.isError && <div><Button busy={query.isFetching} onClick={() => void query.refetch()}>{t("onboard.refresh")}</Button></div>}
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
  const [busyWhat, setBusyWhat] = useState<"" | "next" | "other">("");
  const busy = busyWhat !== "";
  const [error, setError] = useState("");
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [showAllAgents, setShowAllAgents] = useState(false);
  const claimed = useRef(false);
  const promptedPermissions = useRef(false);
  const step = progress.steps[index]?.id;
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

  async function run(action: () => Promise<void>, what: "next" | "other" = "other") {
    if (busy) return;
    setBusyWhat(what); setError("");
    try { await action(); } catch (e) { setError(String(e)); } finally { setBusyWhat(""); }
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
    if (index < progress.steps.length - 1) setIndex(index + 1);
    else void navigate({ to: "/" });
  }

  const installedAgents = snapshot.agents.filter(a => a.installed);
  const hasCodingAgent = installedAgents.some(a => a.id !== "shell");
  const suggestedInstallAgents = !hasCodingAgent
    ? ["claude", "codex", "antigravity"]
        .map(id => snapshot.agents.find(a => a.id === id && !a.installed && a.installHint))
        .filter((a): a is NonNullable<typeof a> => Boolean(a))
    : [];
  const { primary: coreAgents, extraCount } = onboardingCoreAgents(installedAgents, draft.agent);
  const visibleAgents = showAllAgents ? installedAgents : coreAgents;
  const accounts = snapshot.accounts.filter(a => a.agent === draft.agent);
  const ready = step === "owner" ? Boolean(draft.ownerName.trim())
    : step === "agents" ? snapshot.agents.some(a => a.id === draft.agent && a.installed)
    : step === "phone" ? snapshot.paired : true;
  const missingHint = !ready
    ? t(step === "owner" ? "onboard.needOwner" : step === "agents" ? "onboard.needAgent" : "onboard.needPhone")
    : "";
  const qr = pairing && pairing.expiresAt > now ? qrFor(pairing.payload) : null;
  const permissionList = Object.keys(snapshot.permissions) as PermissionName[];
  // Full disk access is the owner's own choice, never part of "ask for all".
  const missingPermissions = permissionList.filter(p => p !== "fullDisk" && snapshot.permissions[p] !== "granted" && snapshot.permissions[p] !== "unsupported");

  return <section className="onboard scr stage-bg" aria-label={t("onboard.title")}>
    <header className="onboard-head">
      <div><h1 className="hero-title">{t("onboard.title")}</h1><p className="muted">{t("onboard.intro")}</p></div>
      <Button disabled={busy} onClick={() => void navigate({ to: "/" })}>{t("onboard.later")}</Button>
    </header>
    {!native && <p className="muted" role="note">{t("onboard.preview")}</p>}
    <div className="onboard-layout">
      <nav className="onboard-steps" aria-label={t("onboard.title")}>
        {progress.steps.map((item, n) => <button key={item.id} type="button" className="nav-btn" aria-current={index === n ? "step" : undefined} disabled={busy} onClick={() => setIndex(n)}>
          <span className="onboard-number" data-done={item.done}>{item.done ? <Check aria-hidden="true" /> : n + 1}</span><span>{t(`onboard.${item.id}`)}</span>
        </button>)}
        <p className="muted">{t("onboard.progress", { done: progress.done, total: progress.steps.length })}</p>
      </nav>
      <Surface className="card onboard-card">
        <h2 className="subheading">{t(`onboard.${step}`)}</h2>
        {error && <p className="onboard-error" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>{error}</span></p>}
        <fieldset disabled={busy}>
          {step === "owner" && <div className="onboard-welcome-face">
            {/* No agent is chosen yet: Desk itself says hello, not a maker. */}
            <AgentAvatar id={draft.agent || "bot-blob-blue"} size="xl" state="idle" />
            <div className="stack onboard-field">
              <label htmlFor="onboarding-name">{t("onboard.owner")}</label>
              <Input id="onboarding-name" value={draft.ownerName} maxLength={80} autoComplete="given-name" onChange={e => patchDraft({ ownerName: e.target.value })} />
              <p className="muted">{t("onboard.nameHint")}</p>
            </div>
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
                      <span className="onboard-agent-who">
                        <AgentAvatar id={agent.id} size="sm" state="idle" />
                        <strong className="onboard-agent-name">{title}</strong>
                      </span>
                      <span className="onboard-agent-check" aria-hidden="true">{selected && <Check size={12} strokeWidth={2.5} />}</span>
                    </span>
                    <span className="onboard-agent-meta">
                      <Badge variant="success">
                        <span className="dot dot--emerald" aria-hidden="true" />
                        {t("onboard.installed")}
                      </Badge>
                      {agent.id !== "shell" && <code>{agent.command || agent.id}</code>}
                    </span>
                  </button>
                </div>;
              })}
            </div>
            {extraCount > 0 && <div>
              <Button size="sm" aria-expanded={showAllAgents} onClick={() => setShowAllAgents(v => !v)}>
                {showAllAgents ? t("onboard.fewerAgents") : t("onboard.moreAgents", { count: extraCount })}
              </Button>
            </div>}
            {!hasCodingAgent && (
              <div className="onboard-install-guide stack" role="note">
                <strong>{t("onboard.noCodingAgentTitle")}</strong>
                <p className="muted">{t("onboard.noCodingAgentHint")}</p>
                {suggestedInstallAgents.length > 0 && (
                  <div className="stack onboard-commands">
                    <p className="muted">{t("onboard.installCommand")}</p>
                    {suggestedInstallAgents.map(a => (
                      <div key={a.id} className="onboard-account">
                        <strong>{a.name || a.id}</strong>
                        <code>{a.installHint}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <p className="muted">{t("onboard.accountHint")}</p>
            {accounts.length ? accounts.map(account => <div className="onboard-account" key={account.id}>
              <div className="onboard-account-head">
                <strong>{account.name}</strong>
                <Badge variant={account.present ? "success" : "warning"}>
                  <span className={account.present ? "dot dot--emerald" : "dot dot--amber"} aria-hidden="true" />
                  {t(account.present ? "onboard.accountPresent" : "onboard.accountMissing")}
                </Badge>
              </div>
              <code>{account.loginHint}</code>
            </div>) : <p className="muted">{t("onboard.noAccounts")}</p>}
            <div className="row wrap"><Button onClick={() => void run(refresh)}>{t("onboard.refresh")}</Button><Button onClick={() => void navigate({ to: "/accounts" })}>{t("onboard.accountsOpen")}</Button></div>
          </div>}
          {step === "permissions" && <div className="stack">
            <p className="muted">{t("onboard.permissionHint")}</p>
            <div className="onboard-rows">{permissionList.map(permission => {
              const status = snapshot.permissions[permission];
              const optional = permission === "fullDisk" && status === "denied";
              const badgeClass = status === "granted" ? "badge--emerald" : optional ? "" : status === "denied" ? "badge--rose" : "badge--amber";
              const dotClass = status === "granted" ? "dot dot--emerald" : optional ? "dot" : status === "denied" ? "dot dot--rose" : "dot dot--amber";
              const actionLabel = status === "denied" || status === "restricted" ? t("onboard.openPermission") : t("onboard.requestPermission");
              return <div className="onboard-permission" key={permission}>
                <div>
                  <strong>{t(`onboard.${permission}`)}</strong>
                  <Badge className={badgeClass}><span className={dotClass} aria-hidden="true" />{t(optional ? "onboard.optional" : `onboard.${status}`)}</Badge>
                  {permission === "fullDisk" && <p className="muted">{t("onboard.fullDiskHint")}</p>}
                </div>
                {status !== "granted" && <Button disabled={!native || snapshot.platform !== "macos"} onClick={() => void run(async () => { await onboardingApi.openPermission(permission); await refresh(); })}>{actionLabel}</Button>}
              </div>;
            })}</div>
            <div className="row wrap">
              {missingPermissions.length > 0 && <Button disabled={!native || snapshot.platform !== "macos"} onClick={() => void run(async () => { for (const permission of missingPermissions) { await onboardingApi.openPermission(permission); } await refresh(); })}>{t("onboard.requestAllPermissions")}</Button>}
              <Button onClick={() => void run(refresh)}>{t("onboard.refresh")}</Button>
            </div>
          </div>}
          {step === "features" && <div className="stack">
            <p className="muted">{t("onboard.featureHint")}</p>
            <p className="muted">{t("onboard.clickFreeHint")}</p>
            <div className="onboard-permission"><div><strong>{t("onboard.voice")}</strong><p className="muted">{t("onboard.voiceHint")}</p></div><Switch label={t("onboard.voice")} checked={draft.voiceEnabled === true} onChange={value => patchDraft({ voiceEnabled: value })} /></div>
            {draft.voiceEnabled === true && native && <Zonos3DownloadPanel />}
            <div className="onboard-permission"><div><strong>{t("onboard.gestures")}</strong><p className="muted">{t("onboard.gesturesHint")}</p></div><Switch label={t("onboard.gestures")} checked={draft.gesturesEnabled === true} onChange={value => patchDraft({ gesturesEnabled: value })} /></div>
          </div>}
          {step === "theme" && <div className="stack">
            <p className="muted">{t("onboard.themeHint")}</p>
            <div className="opt-themes onboard-themes" role="radiogroup" aria-label={t("onboard.theme")}>{WINDOW_THEMES.map(theme => {
              const selected = (draft.windowTheme || "obsidian") === theme.id;
              return (
                <button key={theme.id} type="button" className="opt-choice" role="radio" aria-checked={selected} onClick={() => patchDraft({ windowTheme: theme.id })}>
                  <WindowThemePreview theme={theme} selected={selected} />
                </button>
              );
            })}</div>
          </div>}
          {step === "phone" && <div className="stack">
            <p className="muted">{t("onboard.phoneHint")}</p>
            <PhoneApps />
            <div role="status"><Badge variant={snapshot.paired ? "success" : "default"}><span className={snapshot.paired ? "dot dot--emerald" : "dot"} aria-hidden="true" />{t(snapshot.paired ? "onboard.paired" : "onboard.notPaired")}</Badge></div>
            {qr && <svg className="onboard-qr" viewBox={qr.view} role="img" aria-label={t("onboard.qrLabel")}><path d={qr.path} /></svg>}
            {pairing && !qr && <p role="status">{t("onboard.expiredQr")}</p>}
            <div className="row wrap">
              <Button disabled={!native} onClick={() => void run(async () => { await api.remoteStart(); setPairing(await api.remotePairing()); setNow(Math.floor(Date.now() / 1000)); })}>{t("onboard.makeQr")}</Button>
              {!snapshot.paired && <Button onClick={() => void run(async () => { await save({ phone: "skipped" }); setIndex(index + 1); })}>{t("onboard.skipPhone")}</Button>}
            </div>
          </div>}
          {step === "legacy" && <div className="stack">
            <p className="muted">{t("onboard.legacyHint")}</p>
            <strong>{t(draft.legacy === "done" ? "onboard.legacyImported" : snapshot.legacy === "available" ? "onboard.legacyFound" : "onboard.legacyMissing")}</strong>
            {snapshot.legacy === "available" && draft.legacy !== "done" && <div><Button disabled={!native} onClick={() => void run(async () => {
              const saved = await onboardingApi.importLegacy(); setDraft(saved);
              await qc.invalidateQueries({ queryKey: ["bootstrap"] }); await refresh();
            })}>{t("onboard.import")}</Button></div>}
          </div>}
        </fieldset>
        <footer className="onboard-footer">
          <Button disabled={busy || index === 0} onClick={() => setIndex(index - 1)}>{t("onboard.back")}</Button>
          <div className="onboard-footer-next">
            {missingHint && <span className="onboard-footer-hint" role="status">{missingHint}</span>}
            <Button variant="primary" busy={busyWhat === "next"} disabled={!ready || (busy && busyWhat !== "next")} title={missingHint || undefined} onClick={() => void run(next, "next")}>{busyWhat === "next" ? t("onboard.saving") : step === "legacy" ? t("onboard.finish") : t("onboard.next")}</Button>
          </div>
        </footer>
      </Surface>
    </div>
  </section>;
}
