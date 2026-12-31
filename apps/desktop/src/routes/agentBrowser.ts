import type { ScreenPermissions } from "@desk2/protocol";
import type { AgentBrowserAction, AgentBrowserStatus } from "@/lib/api";
import { plural } from "@/lib/answerParts";
import type { TFn } from "@/state/prefs";

export type BrowserRequest =
  | AgentBrowserAction
  | "recheck"
  | "restart"
  | "openFda"
  | { kind: "importCookies"; sourceIds: string[] }
  | { kind: "importProfiles"; sourceIds: string[] }
  | { kind: "importFolder"; browser: string }
  | { kind: "refreshProfile"; profileId: string }
  | { kind: "setDefaultProfile"; profileId: string | null }
  | { kind: "removeProfile"; profileId: string };

export const BROWSER_CLIENTS = [["claude", "Claude Code"], ["codex", "Codex"], ["gemini", "Gemini"]] as const;

export type Tone = "emerald" | "amber" | "rose" | "";
/** One line of "To do": what is missing and the button that settles it. */
export interface Todo<A> { text: string; tone: "amber" | "rose"; label?: string; main?: boolean; action?: A }
export interface CardState<A> { tone: Tone; badge: string; todo: Todo<A>[]; access: string }

export type BrowserTodo = BrowserRequest | "addProfile";
export type ComputerTodo = "accessibility" | "screenRecording" | "inputMonitoring" | "recheck";
export interface ComputerCapabilityRow {
  id: string;
  name: string;
  hint: string;
  status: string;
  tone: "emerald" | "amber" | "";
}
export interface ComputerCard extends CardState<ComputerTodo> {
  on: boolean;
  supported: boolean;
  isMac: boolean;
  canToggle: boolean;
  hasScreenshots: boolean;
  lacking: number;
  permissions: string;
  capabilities: ComputerCapabilityRow[];
}

export function browserReport(status: AgentBrowserStatus, t: TFn) {
  return BROWSER_CLIENTS.map(([id, name]) => `${name}: ${t(status.agents[id] ? "opt.browser.connected" : "opt.browser.disconnected")}`).join(" · ");
}

/** What the browser card says, from one answer of the backend. */
export function browserCard(status: AgentBrowserStatus | undefined, error: unknown, t: TFn) {
  const recheck = { label: t("opt.browser.check"), action: "recheck" as const };
  if (!status) {
    const card: CardState<BrowserTodo> = error
      ? { tone: "rose", badge: t("opt.browser.failed"), access: "–", todo: [{ tone: "rose", text: String(error), main: true, ...recheck }] }
      : { tone: "", badge: t("opt.browser.loading"), access: "–", todo: [] };
    return { ...card, program: "–", profile: "–", on: false, canToggle: false };
  }
  const on = status.browserUse;
  const pending = status.profile === "pending", signingIn = status.profile === "signingIn";
  const chosen = status.profiles.find((p) => p.isDefault);
  // The browser of the default profile is gone: no other one can open that profile.
  const orphan = chosen && !chosen.available ? chosen : undefined;
  const noBrowser = !status.browser;
  const logins = status.cookiesReady && !orphan;
  const connected = BROWSER_CLIENTS.filter(([id]) => status.agents[id]);
  const missing = BROWSER_CLIENTS.filter(([id]) => !status.agents[id]);
  const issue = error ? String(error) : orphan ? null : status.issue;

  const todo: Todo<BrowserTodo>[] = [];
  if (noBrowser || orphan) todo.push({ tone: "rose", text: orphan?.unavailableReason ?? t("opt.browser.todoInstall"), main: true, ...recheck });
  else if (pending) todo.push({ tone: "amber", text: t("opt.browser.todoShare"), main: true, label: t("opt.browser.share"), action: "share" });
  else if (signingIn) todo.push({ tone: "amber", text: t("opt.browser.todoSignIn") });
  else if (!logins) todo.push({ tone: "amber", text: t("opt.browser.todoProfile"), main: true, label: t("opt.browser.addProfile"), action: "addProfile" });
  if (issue) todo.push({ tone: "rose", text: issue, ...(on ? { label: t("opt.browser.restart"), action: "restart" as const } : recheck) });
  if (!status.npxAvailable) todo.push({ tone: "amber", text: t("opt.browser.todoNpx"), ...recheck });
  if (missing.length) todo.push({ tone: "amber", text: t("opt.browser.todoAgents", { names: missing.map(([, name]) => name).join(", ") }), label: t("opt.browser.connect"), action: "install" });

  const [tone, badge]: [Tone, string] = noBrowser || orphan ? ["rose", t("opt.browser.none")]
    : pending ? ["amber", t("opt.browser.waiting")]
    : signingIn ? ["amber", t("opt.browser.signingIn")]
    : !on ? ["", t("opt.browser.off")]
    : issue || !status.npxAvailable || !connected.length ? ["amber", t("opt.browser.attention")]
    : !logins ? ["amber", t("opt.browser.noLogins")]
    : ["emerald", t("opt.browser.works")];
  return {
    tone, badge, todo, on,
    program: orphan ? t("opt.browser.notFoundName", { name: orphan.browserName }) : status.browser ?? t("opt.browser.notFound"),
    profile: chosen?.name ?? t(pending ? "opt.browser.profileNew" : logins ? "opt.browser.profileManual" : "opt.browser.profileNone"),
    access: on ? `${t(logins ? "opt.browser.accessLogins" : "opt.browser.accessGuest")} ${t("opt.browser.accessLocal")}`
      : t(noBrowser || orphan || pending || signingIn ? "opt.browser.noAccess" : "opt.browser.noAccessOff"),
    // The off switch always works.
    canToggle: on || !(noBrowser || orphan || pending || signingIn || status.profile === "incomplete"),
  };
}

export function profilesSummary(status: AgentBrowserStatus | undefined, t: TFn): string {
  if (!status) return "";
  if (status.profile === "pending") return t("opt.browser.sumWaiting");
  const n = status.profiles.length;
  if (!n) return t(status.cookiesReady ? "opt.browser.profileManual" : "opt.browser.sumNone");
  const name = status.profiles.find((p) => p.isDefault)?.name ?? "–";
  return t(plural(n, "opt.browser.sumOne", "opt.browser.sumFew", "opt.browser.sumMany") as "opt.browser.sumOne", { n, name });
}

/** What the computer card says. `guardError`: Desk cannot watch for Esc Esc, so it refuses every action. */
export function computerCard(perms: ScreenPermissions | undefined, error: unknown, guardError: string | undefined, enabled: boolean, t: TFn): ComputerCard {
  const platform = perms?.platform ?? "macos";
  const isMac = platform === "macos";
  const supported = perms?.supported !== false;
  const on = enabled && supported;
  const base: ComputerCard = {
    on,
    supported,
    isMac,
    canToggle: supported,
    hasScreenshots: !!perms?.screenRecording,
    lacking: 0,
    permissions: "–",
    access: "–",
    tone: "" as Tone,
    badge: "",
    todo: [],
    capabilities: [],
  };
  if (!perms) {
    if (!error) return { ...base, canToggle: false, badge: t("opt.browser.loading") };
    return { ...base, canToggle: false, tone: "rose", badge: t("opt.browser.failed"), todo: [{ tone: "rose", text: String(error), main: true, label: t("opt.browser.check"), action: "recheck" }] };
  }
  if (!supported) {
    return {
      ...base,
      canToggle: false,
      badge: t("opt.computer.unavailable"),
      access: perms.platform ? (perms.reason ?? t("opt.computer.unavailable")) : t("opt.computer.macOnly"),
    };
  }

  if (isMac) {
    const todo: Todo<ComputerTodo>[] = [];
    const settings = t("opt.computer.settings");
    if (!perms.accessibility) todo.push({ tone: "amber", text: t("opt.computer.todoAccessibility"), main: true, label: settings, action: "accessibility" });
    if (!perms.screenRecording) todo.push({ tone: "amber", text: t("opt.computer.todoScreen"), label: settings, action: "screenRecording" });
    if (on && guardError) todo.push({ tone: "amber", text: t("opt.computer.todoInput"), main: perms.accessibility, label: settings, action: "inputMonitoring" });
    const broken = !perms.accessibility || !!guardError;
    const [tone, badge]: [Tone, string] = !on ? ["", t("opt.browser.off")] : broken ? ["amber", t("opt.computer.noConsent")] : ["emerald", t("opt.browser.works")];
    const lacking = todo.length;
    return {
      ...base,
      tone,
      badge,
      todo,
      lacking,
      permissions: t((["opt.computer.permsOk", "opt.computer.permsOne", "opt.computer.permsTwo", "opt.computer.permsThree"] as const)[lacking]),
      access: t(on ? "opt.computer.accessOn" : "opt.browser.noAccessOff"),
    };
  }

  const caps = perms.capabilities ?? {
    read: perms.accessibility,
    click: perms.accessibility,
    stop: perms.inputMonitoring,
  };
  const recheck = { label: t("opt.browser.check"), action: "recheck" as const };
  const todo: Todo<ComputerTodo>[] = [];
  const capabilities: ComputerCapabilityRow[] = [];

  if (platform === "windows") {
    const hasScreenshots = !!perms.screenRecording;
    if (on && guardError) {
      todo.push({ tone: "amber", text: guardError, main: true, ...recheck });
    }
    capabilities.push(
      {
        id: "read",
        name: t("opt.computer.capReadWin"),
        hint: t("opt.computer.capReadWinHint"),
        status: t(caps.read ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: caps.read ? "emerald" : "amber",
      },
      {
        id: "click",
        name: t("opt.computer.capClickWin"),
        hint: t("opt.computer.capClickWinHint"),
        status: t(caps.click ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: caps.click ? "emerald" : "amber",
      },
      hasScreenshots
        ? {
            id: "shots",
            name: t("opt.computer.capShotWin"),
            hint: t("opt.computer.capShotWinHint"),
            status: t("opt.computer.capWorks"),
            tone: "emerald",
          }
        : {
            id: "shots",
            name: t("opt.computer.capShotMissing"),
            hint: t("opt.computer.capShotMissingHint"),
            status: t("opt.computer.capMissing"),
            tone: "",
          },
      {
        id: "stop",
        name: t("opt.computer.capStopWin"),
        hint: t("opt.computer.capStopWinHint"),
        status: t(caps.stop && !guardError ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: caps.stop && !guardError ? "emerald" : "amber",
      },
      {
        id: "admin",
        name: t("opt.computer.capAdminWin"),
        hint: t("opt.computer.capAdminWinHint"),
        status: t("opt.computer.capLimited"),
        tone: "",
      },
    );
    const broken = !caps.read || !caps.click || (on && !!guardError);
    const [tone, badge]: [Tone, string] = !on ? ["", t("opt.browser.off")] : broken ? ["amber", t("opt.computer.missingSystem")] : ["emerald", t("opt.browser.works")];
    return {
      ...base,
      hasScreenshots,
      tone,
      badge,
      todo,
      lacking: broken ? Math.max(1, todo.length) : 0,
      permissions: t(hasScreenshots ? "opt.computer.winFullReady" : "opt.computer.winReady"),
      access: hasScreenshots
        ? t(on ? "opt.computer.accessOn" : "opt.browser.noAccessOff")
        : t(on ? "opt.computer.accessWords" : "opt.computer.accessWordsOff"),
      capabilities,
    };
  }

  // Linux (X11: full computer control + screenshots; Wayland: read-only with clear explanation).
  const session = perms.session ?? "x11";
  const isWayland = session.startsWith("wayland");
  const sessionLabel =
    session === "wayland-gnome"
      ? t("opt.computer.linuxSessionGnome")
      : session === "wayland-kde"
        ? t("opt.computer.linuxSessionKde")
        : isWayland
          ? t("opt.computer.linuxSessionWayland")
          : t("opt.computer.linuxSessionX11");

  if (!caps.read) todo.push({ tone: "amber", text: t("opt.computer.todoAtspi"), main: true, ...recheck });
  if (isWayland) {
    todo.push({ tone: "amber", text: t("opt.computer.todoWayland"), main: caps.read, ...recheck });
  } else {
    if (!caps.click) todo.push({ tone: "amber", text: t("opt.computer.todoXtest"), main: caps.read, ...recheck });
    if (!perms.screenRecording) todo.push({ tone: "amber", text: t("opt.computer.todoX11Shot"), main: caps.read && caps.click, ...recheck });
    if (on && guardError) todo.push({ tone: "amber", text: guardError, main: caps.read && caps.click && perms.screenRecording, ...recheck });
  }

  capabilities.push({
    id: "read",
    name: t("opt.computer.capReadLinux"),
    hint: t("opt.computer.capReadLinuxHint"),
    status: t(caps.read ? "opt.computer.capWorks" : "opt.computer.capMissing"),
    tone: caps.read ? "emerald" : "amber",
  });
  if (isWayland) {
    capabilities.push(
      {
        id: "click",
        name: t("opt.computer.capClickWayland"),
        hint: t("opt.computer.capClickWaylandHint"),
        status: t("opt.computer.capMissing"),
        tone: "amber",
      },
      {
        id: "shots",
        name: t("opt.computer.capShotWayland"),
        hint: t("opt.computer.capShotWaylandHint"),
        status: t("opt.computer.capMissing"),
        tone: "amber",
      },
      {
        id: "stop",
        name: t("opt.computer.capStopLinux"),
        hint: t("opt.computer.capStopWaylandHint"),
        status: t("opt.computer.capMissing"),
        tone: "amber",
      },
    );
  } else {
    const stopWorks = caps.stop && !(on && guardError);
    capabilities.push(
      {
        id: "click",
        name: t("opt.computer.capClickX11"),
        hint: t("opt.computer.capClickX11Hint"),
        status: t(caps.click ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: caps.click ? "emerald" : "amber",
      },
      {
        id: "shots",
        name: t("opt.computer.capShotX11"),
        hint: t("opt.computer.capShotX11Hint"),
        status: t(perms.screenRecording ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: perms.screenRecording ? "emerald" : "amber",
      },
      {
        id: "stop",
        name: t("opt.computer.capStopLinux"),
        hint: t("opt.computer.capStopLinuxHint"),
        status: t(stopWorks ? "opt.computer.capWorks" : "opt.computer.capMissing"),
        tone: stopWorks ? "emerald" : "amber",
      },
      {
        id: "root",
        name: t("opt.computer.capRootLinux"),
        hint: t("opt.computer.capRootLinuxHint"),
        status: t("opt.computer.capLimited"),
        tone: "",
      },
    );
  }

  const lacking = todo.length;
  const broken = lacking > 0;
  const [tone, badge]: [Tone, string] = isWayland
    ? ["amber", on ? t("opt.computer.missingSystem") : t("opt.computer.waylandReadOnly")]
    : !on
      ? ["", t("opt.browser.off")]
      : broken
        ? ["amber", t("opt.computer.missingSystem")]
        : ["emerald", t("opt.browser.works")];
  return {
    ...base,
    on: isWayland ? on : on,
    canToggle: !isWayland || on,
    tone,
    badge,
    todo,
    lacking,
    permissions: broken
      ? `${sessionLabel} · ${lacking === 1 ? t("opt.computer.systemMissing1") : t("opt.computer.systemMissing", { n: lacking })}`
      : `${sessionLabel} · ${t("opt.computer.systemOk")}`,
    access: t(isWayland ? "opt.computer.accessWayland" : on ? "opt.computer.accessOn" : "opt.browser.noAccessOff"),
    capabilities,
  };
}
