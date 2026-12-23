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
export interface ComputerCard extends CardState<ComputerTodo> { on: boolean; supported: boolean; lacking: number; permissions: string }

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
  const supported = perms?.supported !== false;
  const on = enabled && supported;
  const base = { on, supported, lacking: 0, permissions: "–", access: "–", tone: "" as Tone, todo: [] };
  if (!perms) {
    if (!error) return { ...base, badge: t("opt.browser.loading") };
    return { ...base, tone: "rose", badge: t("opt.browser.failed"), todo: [{ tone: "rose", text: String(error), main: true, label: t("opt.browser.check"), action: "recheck" }] };
  }
  if (!supported) return { ...base, badge: t("opt.computer.unavailable"), access: t("opt.computer.macOnly") };
  const todo: Todo<ComputerTodo>[] = [];
  const settings = t("opt.computer.settings");
  if (!perms.accessibility) todo.push({ tone: "amber", text: t("opt.computer.todoAccessibility"), main: true, label: settings, action: "accessibility" });
  if (!perms.screenRecording) todo.push({ tone: "amber", text: t("opt.computer.todoScreen"), label: settings, action: "screenRecording" });
  if (on && guardError) todo.push({ tone: "amber", text: t("opt.computer.todoInput"), main: perms.accessibility, label: settings, action: "inputMonitoring" });
  const broken = !perms.accessibility || !!guardError;
  const [tone, badge]: [Tone, string] = !on ? ["", t("opt.browser.off")] : broken ? ["amber", t("opt.computer.noConsent")] : ["emerald", t("opt.browser.works")];
  const lacking = todo.length;
  return {
    ...base, tone, badge, todo, lacking,
    permissions: t((["opt.computer.permsOk", "opt.computer.permsOne", "opt.computer.permsTwo", "opt.computer.permsThree"] as const)[lacking]),
    access: t(on ? "opt.computer.accessOn" : "opt.browser.noAccessOff"),
  };
}
