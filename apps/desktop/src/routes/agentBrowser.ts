import type { AgentBrowserAction, AgentBrowserStatus } from "@/lib/api";
import type { TFn } from "@/state/prefs";

export type BrowserRequest =
  | AgentBrowserAction
  | "recheck"
  | "openFda"
  | { kind: "importCookies"; sourceId?: string }
  | { kind: "importProfiles"; sourceIds: string[] }
  | { kind: "importFolder"; browser: string }
  | { kind: "refreshProfile"; profileId: string }
  | { kind: "setDefaultProfile"; profileId: string | null }
  | { kind: "removeProfile"; profileId: string };

export interface BrowserSelection {
  selectedIds: string[];
  toggle: (sourceId: string) => void;
}

const clients = [["claude", "Claude Code"], ["codex", "Codex"], ["gemini", "Gemini"]] as const;

export function browserReport(status: AgentBrowserStatus, t: TFn) {
  return clients.map(([id, name]) =>
    `${name} ${t(status.agents[id] ? "opt.browser.yes" : "opt.browser.no")}`
  ).join(" · ");
}

function formatRefresh(ms: number, t: TFn): string {
  if (!ms || ms <= 0) return t("opt.browser.never");
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

function platformKey(platform: AgentBrowserStatus["platform"] | undefined) {
  if (platform === "windows") return "opt.browser.platform.windows";
  if (platform === "linux") return "opt.browser.platform.linux";
  return "opt.browser.platform.macos";
}

type DiscoveredSource = AgentBrowserStatus["sourceProfiles"][number] & {
  accessBlocked?: boolean;
};

/** Derive the whole card from a single backend snapshot, including after a partial install. */
export function browserSection(
  status: AgentBrowserStatus | undefined,
  busy: boolean,
  error: unknown,
  request: (action: BrowserRequest) => void,
  t: TFn,
  selection?: BrowserSelection,
) {
  const count = clients.filter(([id]) => status?.agents[id]).length;
  const installed = count === clients.length;
  const on = !!status?.browserUse;
  const pending = status?.profile === "pending";
  const signingIn = status?.profile === "signingIn";
  const shared = status?.profile === "shared";
  const profiles = status?.profiles ?? [];
  const defaultProfile = profiles.find((p) => p.isDefault);
  const defaultUnavailable = !!defaultProfile && !defaultProfile.available;
  const cookiesReady = !!status && !defaultUnavailable && (status.cookiesReady ?? shared);
  const rawSources = (status?.sourceProfiles ?? []) as DiscoveredSource[];
  const selectedSet = new Set(selection?.selectedIds ?? []);
  const disabled = busy || !status?.browser;
  const hint = !status ? t("opt.browser.loading")
    : status.preview ? t("opt.browser.preview")
    : status.browser ? t("opt.browser.hint", { name: status.browser })
    : t("opt.browser.unavailable");
  const signInHint = signingIn ? t("opt.browser.signingIn")
    : pending ? t("opt.browser.pending")
    : defaultUnavailable ? (defaultProfile?.unavailableReason ?? t("opt.browser.signInHint"))
    : cookiesReady && defaultProfile?.available ? t("opt.browser.cookiesReady")
    : shared && cookiesReady ? t("opt.browser.shared")
    : t("opt.browser.signInHint");
  const sourceProfiles = rawSources
    .filter((src) => src.browserInstalled)
    .map((src) => {
      const accessBlocked = Boolean(src.accessBlocked);
      const rowDisabled = busy || !src.browserInstalled || src.locked || accessBlocked;
      return {
        sourceId: src.sourceId,
        name: src.name,
        browser: src.browser,
        browserName: src.browserName,
        folder: src.folder,
        email: src.email ?? "",
        extText: accessBlocked ? "macOS TCC" : t("opt.browser.extCount", { n: src.extensionCount }),
        locked: src.locked,
        lockedLabel: t("opt.browser.locked"),
        accessBlocked,
        accessBlockedLabel: "Wymaga dostępu macOS",
        pickFolderLabel: "Wybierz folder…",
        pickFolder: () => request({ kind: "importFolder", browser: src.browser }),
        alreadyImported: src.alreadyImported,
        alreadyImportedLabel: t("opt.browser.alreadyImported"),
        missingBrowser: !src.browserInstalled,
        missingBrowserLabel: t("opt.browser.missingBrowser"),
        checked: selectedSet.has(src.sourceId) && !rowDisabled,
        disabled: rowDisabled,
        toggle: () => selection?.toggle(src.sourceId),
      };
    });
  const hasAccessBlocked = sourceProfiles.some((s) => s.accessBlocked);
  const validSelected = sourceProfiles.filter((s) => s.checked).map((s) => s.sourceId);
  const profileRows = profiles.map((p) => ({
    id: p.id,
    name: p.name,
    browserName: p.browserName,
    folder: p.folder,
    email: p.email ?? "",
    extText: t("opt.browser.extCount", { n: p.extensionCount }),
    refreshText: t("opt.browser.lastRefresh", { when: formatRefresh(p.lastRefreshMs, t) }),
    isDefault: p.isDefault,
    active: p.active,
    available: p.available,
    unavailable: !p.available,
    unavailableReason: p.unavailableReason ?? "",
    cookiesOnly: p.cookiesOnly,
    cookiesOnlyLabel: t("opt.browser.cookiesOnly"),
    defaultBadge: t("opt.browser.defaultBadge"),
    activeBadge: t("opt.browser.activeBadge"),
    setDefaultLabel: t("opt.browser.setDefault"),
    setDefaultDisabled: busy || p.isDefault || !p.available,
    setDefault: () => request({ kind: "setDefaultProfile", profileId: p.id }),
    refreshLabel: t("opt.browser.refresh"),
    refreshDisabled: busy || p.active,
    refresh: () => request({ kind: "refreshProfile", profileId: p.id }),
    removeLabel: t("opt.browser.remove"),
    removeDisabled: busy || p.active,
    remove: () => request({ kind: "removeProfile", profileId: p.id }),
  }));
  return {
    title: t("opt.t.browser"), intro: t("opt.browser.intro"), use: t("opt.browser.use"), on, hint,
    issue: error ? String(error) : status?.issue,
    steps: status ? Number(installed) + Number(cookiesReady) : "–",
    toggleDisabled: busy || (!on && (disabled || signingIn || pending || status?.profile === "incomplete")),
    toggle: () => request(on ? "disable" : "enable"),
    skill: t("opt.browser.skill"), installed,
    badge: installed ? "badge t-emerald" : "badge t-amber",
    badgeText: !status ? t("opt.browser.loading") : installed ? t("opt.browser.installed")
      : count ? t("opt.browser.partial") : t("opt.browser.missing"),
    skillHint: status?.npxAvailable === false ? t("opt.browser.npx") : t("opt.browser.skillHint"),
    mcpHint: t("opt.browser.mcpHint"),
    report: status ? browserReport(status, t) : "",
    installDisabled: busy || !status || installed, install: () => request("install"),
    installLabel: t("opt.browser.install"), checkLabel: t("opt.browser.check"),
    check: () => request("recheck"), busy,
    cookies: t("opt.browser.cookies"),
    cookiesReady,
    importCookiesLabel: t("opt.browser.import"),
    importCookiesDisabled: busy || !status || on || signingIn,
    importCookies: () => request({ kind: "importCookies" }),
    platformNote: t(platformKey(status?.platform)),
    signInDisabled: disabled || on || signingIn,
    signIn: () => request(pending ? "share" : "signIn"),
    signInLabel: pending ? t("opt.browser.share") : shared ? t("opt.browser.signInAgain") : t("opt.browser.signIn"),
    signInHint: on ? [signInHint, t("opt.browser.disableFirst")].filter(Boolean).join(" ") : signInHint,
    profilesTitle: t("opt.browser.profilesTitle"),
    profilesEmpty: t("opt.browser.profilesEmpty"),
    noProfiles: profileRows.length === 0,
    profiles: profileRows,
    sourceTitle: t("opt.browser.sourceTitle"),
    sourceHint: t("opt.browser.sourceHint"),
    sourceEmpty: t("opt.browser.sourceEmpty"),
    noSourceProfiles: sourceProfiles.length === 0,
    sourceProfiles,
    hasAccessBlocked,
    openFdaLabel: "Otwórz Pełny dostęp do dysku",
    openFda: () => request("openFda"),
    importSelectedLabel: t("opt.browser.importSelected", { n: validSelected.length }),
    importSelectedDisabled: busy || !status || validSelected.length === 0,
    importSelected: () => request({ kind: "importProfiles", sourceIds: validSelected }),
    limitsTitle: t("opt.browser.limitsTitle"),
    limits: [
      { text: t("opt.browser.limit1") },
      { text: t("opt.browser.limit2") },
      { text: t("opt.browser.limit3") },
    ],
    tryTitle: t("opt.browser.try"), tryHint: t("opt.browser.tryHint"), copyLabel: t("opt.browser.copy"),
    examples: [t("opt.browser.example1"), t("opt.browser.example2"), t("opt.browser.example3")],
  };
}
