// Options → Browser and computer: two cards with the state on top, the details folded below.
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Layout } from "@desk2/protocol";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api, isTauriRuntime, type AgentBrowserStatus } from "@/lib/api";
import { computer, idleComputer } from "@/lib/computer";
import { SCREEN_ROUTE } from "@/lib/nav";
import { onboardingApi } from "@/lib/onboardingApi";
import { useDesk } from "@/state/deskContext";
import { usePrefs, useT } from "@/state/prefs";
import { BROWSER_CLIENTS, browserCard, browserReport, computerCard, profilesSummary, type BrowserRequest, type BrowserTodo, type CardState, type ComputerTodo } from "./agentBrowser";

const GLOBE = <><circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20" /></>;
const SCREEN = <><rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></>;
const stroke = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

/** `about` says which row a button belongs to, for a person who hears it without the row. */
function Btn({ children, onClick, main, disabled, about }: { children: string; onClick: () => void; main?: boolean; disabled?: boolean; about?: string }) {
  return (
    <button type="button" className={`${main ? "btn-primary" : "btn-ghost"} btn-sm`} disabled={disabled} aria-label={about ? `${children}: ${about}` : undefined} onClick={onClick}>
      {children}
    </button>
  );
}

function Card<A>({ icon, title, card, on, canToggle, onToggle, onTodo, busy, facts, children }: {
  icon: ReactNode; title: string; card: CardState<A>; on: boolean; canToggle: boolean; onToggle: () => void;
  onTodo: (action: A) => void; busy: boolean; facts: [string, ReactNode][]; children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="surface card can">
      <div className="can-head">
        <svg width="20" height="20" {...stroke}>{icon}</svg>
        <div className="grow"><h2 className="section">{title}</h2><span className={`badge ${card.tone && `badge--${card.tone}`}`} role="status">{card.badge}</span></div>
        <Switch label={title} checked={on} disabled={!canToggle} onChange={onToggle} />
      </div>
      {card.todo.length > 0 && (
        <div className="can-todo opt-step">
          <span className="ui-strong">{t("opt.browser.todo")}</span>
          {card.todo.map(({ text, tone, label, main, action }) => (
            <div className="between" key={text}>
              <span><span className={`dot dot--${tone}`} aria-hidden="true" /><span>{text}</span></span>
              {label && action !== undefined && <Btn main={main} disabled={busy} about={text} onClick={() => onTodo(action)}>{label}</Btn>}
            </div>
          ))}
        </div>
      )}
      <dl className="can-facts">
        {facts.map(([name, value]) => <div className="can-fact" key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      {children}
    </div>
  );
}

/** A row of a list in Options that opens. */
export function Fold({ title, sum = "", children, ref }: { title: string; sum?: string; children: ReactNode; ref?: Ref<HTMLDetailsElement> }) {
  return (
    <details className="fold" ref={ref}>
      <summary><svg className="chev" {...stroke}><path d="m6 9 6 6 6-6" /></svg><span className="section">{title}</span><span className="sum">{sum}</span></summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

export function BrowserComputerSection() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { layout, updateLayout } = useDesk();
  const profilesFold = useRef<HTMLDetailsElement>(null);
  const failed = (e: unknown) => toast(String(e));

  const browserKey = ["agentBrowser", layout?.browser];
  const [picked, setPicked] = useState<string[]>([]);
  const change = useMutation({
    mutationFn: async (action: BrowserRequest): Promise<{ status: AgentBrowserStatus; message?: string | null }> => {
      if (action === "recheck") return { status: await api.agentBrowserStatus(true) };
      if (action === "restart") {
        await api.agentBrowserApply("disable");
        return { status: await api.agentBrowserApply("enable") };
      }
      if (action === "openFda") {
        await api.agentBrowserOpenFda();
        return { status: await api.agentBrowserStatus(true), message: t("opt.computer.fullDiskOpened") };
      }
      if (typeof action === "string") return { status: await api.agentBrowserApply(action) };
      if (action.kind === "importCookies") {
        // Nothing chosen: the backend takes the usual profile of the browser from Options.
        let out = await api.agentBrowserImportCookies(action.sourceIds[0]);
        for (const id of action.sourceIds.slice(1)) out = await api.agentBrowserImportCookies(id);
        return out;
      }
      if (action.kind === "importProfiles") return api.agentBrowserImportProfiles(action.sourceIds);
      if (action.kind === "importFolder") return api.agentBrowserImportFolder(action.browser);
      if (action.kind === "refreshProfile") return api.agentBrowserRefreshProfile(action.profileId);
      if (action.kind === "setDefaultProfile") return api.agentBrowserSetDefaultProfile(action.profileId);
      return api.agentBrowserRemoveProfile(action.profileId);
    },
    onSuccess: async ({ status, message }, action) => {
      await qc.cancelQueries({ queryKey: browserKey });
      qc.setQueryData(browserKey, status);
      if (typeof action !== "string" && (action.kind === "importProfiles" || action.kind === "importCookies")) setPicked([]);
      if (action === "install" || action === "recheck") toast(status.preview ? t("opt.browser.preview") : browserReport(status, t));
      else if (message) toast(message);
    },
    onError: (e) => {
      failed(e);
      void qc.invalidateQueries({ queryKey: browserKey });
    },
  });
  const browser = useQuery({
    queryKey: browserKey, queryFn: () => api.agentBrowserStatus(), retry: false, enabled: !!layout, refetchOnMount: "always",
    // Avoid hammering Windows share_mode(0) lock probes every 3 s while Options is open.
    refetchInterval: ({ state }) => !change.isPending && (state.data?.browserUse || state.data?.profile === "signingIn")
      ? (state.data?.platform === "windows" ? 30000 : 3000)
      : false,
  });

  const perms = useQuery({ queryKey: ["screen-permissions"], queryFn: () => api.screenPermissions(), retry: false, refetchOnMount: "always" });
  const fullDisk = useQuery({ queryKey: ["full-disk"], queryFn: () => onboardingApi.fullDisk(), retry: false, refetchOnMount: "always" });
  const fn = useQuery({ queryKey: ["voice-shortcut"], queryFn: () => api.voiceShortcut(), retry: false });
  const [control, setControl] = useState(idleComputer);
  const [fnError, setFnError] = useState("");
  const recheckPerms = () => {
    void perms.refetch();
    void fullDisk.refetch();
    void computer.status().then(setControl).catch(() => {});
  };
  const recheck = useRef(recheckPerms);
  recheck.current = recheckPerms;
  useEffect(() => {
    let alive = true;
    let off: (() => void) | undefined;
    // The person comes back from System Settings.
    const refresh = () => recheck.current();
    void computer.subscribe((s) => { if (alive) setControl(s); }).then((stop) => { if (alive) off = stop; else stop(); }).catch(() => {});
    void computer.status().then((s) => { if (alive) setControl(s); }).catch(() => {});
    window.addEventListener("focus", refresh);
    return () => { alive = false; off?.(); window.removeEventListener("focus", refresh); };
  }, []);

  if (!layout) return null;
  const status = browser.data;
  const busy = change.isPending;
  const request = change.mutate;
  const patch = (p: Partial<Layout>) => updateLayout(p).then(() => recheck.current()).catch(failed);
  const web = browserCard(status, browser.error, t);
  const pc = computerCard(perms.data, perms.error, control.guardError, !!layout.computerUse, t);

  const settings = (pane: "accessibility" | "screenRecording" | "inputMonitoring") => void computer.settings(pane).catch(failed);
  const openProfiles = () => {
    const fold = profilesFold.current;
    if (!fold) return;
    fold.open = true;
    fold.querySelector("summary")?.focus({ preventScroll: true });
    fold.scrollIntoView({ block: "start" });
  };
  const onBrowserTodo = (action: BrowserTodo) => (action === "addProfile" ? openProfiles() : request(action));
  const onComputerTodo = (action: ComputerTodo) => (action === "recheck" ? recheckPerms() : settings(action));
  const fnOn = fn.data?.active === "Fn";
  const fnHint = fnError || (fn.error ? String(fn.error) : "") || (fn.data?.active && !fnOn ? t("opt.fn.active", { keys: fn.data.active }) : "");
  const toggleFn = async () => {
    setFnError("");
    try { qc.setQueryData(["voice-shortcut"], await api.voiceSetShortcut(fnOn ? "off" : "Fn")); }
    catch (e) { setFnError(String(e)); failed(e); }
  };
  const copy = async (text: string) => {
    try {
      if (isTauriRuntime()) await (await import("@tauri-apps/plugin-clipboard-manager")).writeText(text);
      else await navigator.clipboard.writeText(text);
      toast(t("opt.browser.copied"));
    } catch (e) { failed(e); }
  };

  const connected = BROWSER_CLIENTS.filter(([id]) => status?.agents[id]);
  const canControl = pc.supported;
  const mac = pc.supported && pc.isMac;
  /** No agent looks at the screen here: Desk clicks and types only what the person tells it to. */
  const words = canControl && !pc.isMac && !pc.hasScreenshots && pc.capabilities.some((cap) => cap.id === "click" && cap.tone === "emerald");
  const openLive = () => {
    if (!mac) sessionStorage.setItem("desk.openLiveTab", "1");
    void navigate({ to: SCREEN_ROUTE.glos });
    // The screen may be there already, only out of sight; a new one reads the note above.
    if (!mac) window.dispatchEvent(new Event("desk-open-live"));
  };
  const giveCommand = (
    <div className="between">
      <div><span className="section">{t(words ? "opt.live.wordsTitle" : "opt.live.title")}</span><span className="opt-hint">{t(words ? "opt.live.wordsHint" : "opt.live.hint")}</span></div>
      <Btn main={words} about={t(words ? "opt.live.wordsTitle" : "opt.live.title")} onClick={openLive}>{t("opt.live.open")}</Btn>
    </div>
  );

  return (
    <section className="opt-panel opt-browser" aria-label={t("opt.t.browser")}>
      <div className="page">
        <div className="page-head"><h1 className="hero-title">{t("opt.t.browser")}</h1></div>
        {status?.preview && <div className="row muted">{t("opt.browser.preview")}</div>}
        <div className="opt-fields">
          <Card
            icon={GLOBE} title={t("opt.browser.use")} card={web} on={web.on} busy={busy} canToggle={web.canToggle && !busy}
            onToggle={() => request(web.on ? "disable" : "enable")} onTodo={onBrowserTodo}
            facts={[[t("opt.browser.program"), web.program], [t("opt.browser.profile"), web.profile], [t("opt.browser.access"), web.access]]}
          />
          <Card
            icon={SCREEN} title={t(words ? "opt.computer.useWords" : "opt.computer.use")} card={pc} on={pc.on} busy={false} canToggle={pc.canToggle && !!perms.data}
            onToggle={() => void patch({ computerUse: !pc.on })} onTodo={onComputerTodo}
            facts={[
              ...(words ? [
                [t("opt.computer.can"), t("opt.computer.canText")], [t("opt.computer.cannot"), t("opt.computer.cannotText")], [t("opt.computer.dictate"), t("opt.computer.dictateText")],
              ] as [string, ReactNode][] : []),
              ...(mac ? [[t("opt.computer.perms"), pc.permissions]] as [string, ReactNode][] : []),
              ...(!mac && canControl && !words ? [[t("opt.computer.systemStatus"), pc.permissions]] as [string, ReactNode][] : []),
              [t("opt.browser.access"), pc.access],
              ...(pc.on ? [[t("opt.computer.stop"), <><span className="kbd">Esc</span> <span className="kbd">Esc</span> {t("opt.computer.stopHint")}</>]] as [string, ReactNode][] : []),
            ]}
          >
            {pc.on && (
              <div className="can-opts">
                {words && giveCommand}
                {/* About agents, which do not act here. */}
                {!words && <div className="between"><span>{t("opt.computer.ask")}</span><Switch label={t("opt.computer.ask")} checked={layout.computerAsk !== false} onChange={(v) => void patch({ computerAsk: v })} /></div>}
                <div className="between"><span>{t("opt.computer.pause")}</span><Switch label={t("opt.computer.pause")} checked={layout.computerPause !== false} onChange={(v) => void patch({ computerPause: v })} /></div>
              </div>
            )}
          </Card>
        </div>
        <div className="more">
          <h2 className="overline">{t("opt.browser.details")}</h2>
          <div className="surface list opt-list">
            <Fold ref={profilesFold} title={t("opt.browser.profiles")} sum={profilesSummary(status, t)}>
              <Profiles status={status} busy={busy} request={request} picked={picked} setPicked={setPicked} />
            </Fold>
            <Fold title={t("opt.browser.agents")} sum={!status ? "" : connected.length === BROWSER_CLIENTS.length ? connected.map(([, name]) => name).join(", ") : t("opt.browser.agentsSome", { n: connected.length, all: BROWSER_CLIENTS.length })}>
              <div className="group">
                {BROWSER_CLIENTS.map(([id, name]) => {
                  const ok = !!status?.agents[id];
                  return <div className="line" key={id}><span className="row"><span className={`dot dot--${ok ? "emerald" : "amber"}`} aria-hidden="true" />{name}</span><span className="muted">{t(ok ? "opt.browser.connected" : "opt.browser.disconnected")}</span></div>;
                })}
              </div>
              <div className="row wrap">
                <Btn disabled={busy || !status || connected.length === BROWSER_CLIENTS.length} onClick={() => request("install")}>{t("opt.browser.connectMissing")}</Btn>
                <Btn disabled={busy} onClick={() => request("recheck")}>{t("opt.browser.check")}</Btn>
              </div>
              <span className="muted">{t("opt.browser.agentsHint")}</span>
            </Fold>
            {mac && (
              <Fold title={t("opt.computer.perms")} sum={!perms.data ? "" : pc.lacking === 0 ? t("opt.computer.permsOk") : pc.lacking === 1 ? t("opt.computer.permsMissing1") : t("opt.computer.permsMissing", { n: pc.lacking })}>
                <div className="group">
                  <Permission name={t("opt.computer.accessibility")} hint={t("opt.computer.accessibilityHint")} on={perms.data?.accessibility} open={() => settings("accessibility")} />
                  <Permission name={t("opt.computer.screen")} hint={t("opt.computer.screenHint")} on={perms.data?.screenRecording} open={() => settings("screenRecording")} />
                  <Permission name={t("opt.computer.input")} hint={t("opt.computer.inputHint")} open={() => settings("inputMonitoring")} />
                  {fullDisk.data !== "unsupported" && (
                    <Permission
                      name={t("opt.computer.fullDisk")} hint={t("opt.computer.fullDiskHint")} optional
                      on={fullDisk.data === "granted" ? true : fullDisk.data === "denied" ? false : undefined}
                      open={() => void onboardingApi.openPermission("fullDisk").catch(failed)}
                    />
                  )}
                </div>
                <div className="row"><Btn onClick={recheckPerms}>{t("opt.browser.check")}</Btn></div>
              </Fold>
            )}
            {!mac && pc.capabilities.length > 0 && (
              <Fold
                title={t("opt.computer.systemStatus")}
                sum={pc.lacking === 0 ? t("opt.computer.systemOk") : pc.lacking === 1 ? t("opt.computer.systemMissing1") : t("opt.computer.systemMissing", { n: pc.lacking })}
              >
                <div className="group">
                  {pc.capabilities.map((cap) => (
                    <div className="line" key={cap.id}>
                      <span className="who">
                        <span className="row">
                          <span className={`dot ${cap.tone ? `dot--${cap.tone}` : ""}`} aria-hidden="true" />
                          <strong>{cap.name}</strong>
                          <span className="muted">{cap.status}</span>
                        </span>
                        <span className="caption muted">{cap.hint}</span>
                      </span>
                    </div>
                  ))}
                </div>
                <div className="row"><Btn onClick={recheckPerms}>{t("opt.browser.check")}</Btn></div>
              </Fold>
            )}
            {mac && (
              <div className="between">
                <div>
                  <span className="section">{t("opt.fn.before")} <span className="kbd">Fn</span>{t("opt.fn.after")}</span>
                  <span className="opt-hint">{t("opt.fn.hint")}</span>
                  {fnHint && <span role="alert" className="opt-hint t-amber">{fnHint}</span>}
                </div>
                <Switch label={t("opt.fn.label")} checked={fnOn} disabled={!fn.data} onChange={() => void toggleFn()} />
              </div>
            )}
            {canControl && !words && giveCommand}
            <Fold title={t("opt.browser.limitsTitle")}>
              <ul>
                <li>{t("opt.browser.limitCopy")}</li>
                <li>{t("opt.browser.limitPasswords")}</li>
                <li>{t("opt.browser.limitExtensions")}</li>
                <li>{t(`opt.browser.limitKeys.${status?.platform ?? "macos"}`)}</li>
                <li>{t(canControl ? "opt.browser.limitFields" : "opt.browser.limitLogins")}</li>
                {canControl && <li>{t("opt.browser.limitApps")}</li>}
              </ul>
            </Fold>
            <Fold title={t("opt.browser.try")}>
              <div className="group">
                {([1, 2, 3] as const).map((n) => {
                  const text = t(`opt.browser.example${n}`);
                  return <div className="line" key={n}><span>{text}</span><Btn about={text} onClick={() => void copy(text)}>{t("opt.browser.copy")}</Btn></div>;
                })}
              </div>
            </Fold>
          </div>
        </div>
      </div>
    </section>
  );
}

/** `on` undefined: Desk cannot read this one. */
function Permission({ name, hint, on, optional, open }: { name: string; hint: string; on?: boolean; optional?: boolean; open: () => void }) {
  const t = useT();
  const dot = on ? "dot--emerald" : on === false && !optional ? "dot--amber" : "";
  return (
    <div className="line">
      <span className="who">
        <span className="row"><span className={`dot ${dot}`} aria-hidden="true" /><strong>{name}</strong>{on !== undefined && <span className="muted">{t(on ? "opt.computer.on" : "opt.computer.off")}</span>}</span>
        <span className="caption muted">{hint}</span>
      </span>
      <Btn about={name} onClick={open}>{t("opt.computer.openSettings")}</Btn>
    </div>
  );
}

function Profiles({ status, busy, request, picked, setPicked }: {
  status: AgentBrowserStatus | undefined; busy: boolean; request: (action: BrowserRequest) => void; picked: string[]; setPicked: (ids: string[]) => void;
}) {
  const t = useT();
  const { lang } = usePrefs();
  const on = !!status?.browserUse;
  const pending = status?.profile === "pending", signingIn = status?.profile === "signingIn";
  const mine = status?.profiles ?? [];
  const sources = (status?.sourceProfiles ?? []).filter((s) => s.browserInstalled);
  const free = (s: (typeof sources)[number]) => !s.locked && !s.accessBlocked;
  const selected = sources.filter((s) => free(s) && picked.includes(s.sourceId)).map((s) => s.sourceId);
  const when = (ms: number) => (ms > 0
    ? t("opt.browser.refreshed", { when: new Date(ms).toLocaleString(lang, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) })
    : t("opt.browser.neverRefreshed"));
  const extensions = (n: number) => t("opt.browser.extCount", { n });
  const manual = signingIn ? "opt.browser.todoSignIn" : pending ? "opt.browser.manualReady" : status?.defaultProfile ? "opt.browser.manualAgain" : "opt.browser.manualHint";

  return (
    <>
      <div className="group">
        <h3>{t("opt.browser.mine")}</h3>
        {mine.length === 0 && <span className="muted">{t("opt.browser.mineEmpty")}</span>}
        {mine.map((p) => (
          <div className="line" key={p.id} title={t("opt.browser.folder", { name: p.folder })}>
            <span className="who">
              <span className="row wrap">
                <strong>{p.name}</strong>
                {p.isDefault && <span className="badge">{t("opt.browser.defaultBadge")}</span>}
                {p.active && <span className="badge">{t("opt.browser.activeBadge")}</span>}
                {p.cookiesOnly && <span className="badge">{t("opt.browser.cookiesOnly")}</span>}
              </span>
              <span className="caption muted">{[p.browserName, p.email, extensions(p.extensionCount), when(p.lastRefreshMs)].filter(Boolean).join(" · ")}</span>
              {!p.available && p.unavailableReason && <span role="alert" className="caption t-rose">{p.unavailableReason}</span>}
            </span>
            <span className="row wrap">
              <Btn about={p.name} disabled={busy || p.isDefault || !p.available} onClick={() => request({ kind: "setDefaultProfile", profileId: p.id })}>{t("opt.browser.setDefault")}</Btn>
              <Btn about={p.name} disabled={busy || p.active} onClick={() => request({ kind: "refreshProfile", profileId: p.id })}>{t("opt.browser.refresh")}</Btn>
              <Btn about={p.name} disabled={busy || p.active} onClick={() => request({ kind: "removeProfile", profileId: p.id })}>{t("opt.browser.remove")}</Btn>
            </span>
          </div>
        ))}
      </div>
      <div className="group">
        <h3>{t("opt.browser.copyTitle")}</h3>
        <span className="muted">{t("opt.browser.copyHint")}</span>
        {sources.length === 0 ? <span className="muted">{t("opt.browser.copyEmpty")}</span> : (
          <>
            {sources.map((s) => (
              <div className="line" key={s.sourceId} title={t("opt.browser.folder", { name: s.folder })}>
                <label className="check">
                  <input
                    type="checkbox" checked={selected.includes(s.sourceId)} disabled={busy || !free(s)}
                    onChange={() => setPicked(picked.includes(s.sourceId) ? picked.filter((id) => id !== s.sourceId) : [...picked, s.sourceId])}
                  />
                  <span className="who"><strong>{s.name}</strong><span className="caption muted">{[s.browserName, s.email, s.accessBlocked ? "" : extensions(s.extensionCount)].filter(Boolean).join(" · ")}</span></span>
                </label>
                <span className="row wrap">
                  {s.alreadyImported && <span className="badge">{t("opt.browser.alreadyImported")}</span>}
                  {s.accessBlocked ? (
                    <>
                      <span className="badge badge--amber">{t("opt.browser.blocked")}</span>
                      <Btn about={s.name} disabled={busy} onClick={() => request({ kind: "importFolder", browser: s.browser })}>{t("opt.browser.pickFolder")}</Btn>
                    </>
                  ) : s.locked && <span className="badge badge--amber">{t("opt.browser.locked", { name: s.browserName })}</span>}
                </span>
              </div>
            ))}
            <div className="row wrap">
              <Btn disabled={busy || selected.length === 0} onClick={() => request({ kind: "importProfiles", sourceIds: selected })}>{t("opt.browser.copySelected", { n: selected.length })}</Btn>
              <Btn disabled={busy || on || signingIn} onClick={() => request({ kind: "importCookies", sourceIds: selected })}>{t("opt.browser.copyCookies")}</Btn>
              {sources.some((s) => s.accessBlocked) && <Btn disabled={busy} onClick={() => request("openFda")}>{t("opt.computer.fullDisk")}</Btn>}
            </div>
            {on && <span className="caption muted">{t("opt.browser.copyCookiesOff")}</span>}
          </>
        )}
      </div>
      <div className="group">
        <h3>{t("opt.browser.manual")}</h3>
        <div className="line">
          <span className="muted">{t(manual)}{on && ` ${t("opt.browser.manualOff")}`}</span>
          <Btn disabled={busy || !status?.browser || on || signingIn} onClick={() => request(pending ? "share" : "signIn")}>
            {t(pending ? "opt.browser.share" : status?.cookiesReady ? "opt.browser.signInAgain" : "opt.browser.signIn")}
          </Btn>
        </div>
      </div>
    </>
  );
}
