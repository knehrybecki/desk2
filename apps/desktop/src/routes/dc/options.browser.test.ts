import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { translate, type Lang } from "@/i18n";
import { makeTr } from "@/i18n/tpl";
import { api, type AgentBrowserStatus } from "@/lib/api";
import { browserSection, type BrowserSelection } from "../agentBrowser";
import { Component } from "./options.logic";
import template from "./options.tpl.html?raw";

const installed = { claude: true, codex: true, gemini: true };
const initial: AgentBrowserStatus = {
  browser: "Chrome",
  browserUse: false,
  npxAvailable: true,
  profile: "empty",
  cookiesReady: false,
  platform: "macos",
  defaultProfile: null,
  profiles: [],
  sourceProfiles: [],
  issue: null,
  agents: { claude: false, codex: false, gemini: false },
};

function screen(
  status: AgentBrowserStatus | undefined,
  lang: Lang = "pl",
  busy = false,
  error?: string,
  selection?: BrowserSelection,
) {
  const request = vi.fn();
  const agentBrowser = browserSection(status, busy, error, request, (key, vars) => translate(lang, key, vars), selection);
  const tr = makeTr(lang);
  const props = { tab: "browser", tr, agentBrowser, toast: vi.fn(), actions: { copyBrowserPrompt: vi.fn() } };
  const logic = new Component(props);
  const vals = logic.renderVals();
  const html = renderToStaticMarkup(createElement("div", null, renderTemplate(compile(template), vals, tr)));
  return { card: agentBrowser, html, request, props, vals, logic };
}

describe("Browser and computer settings", () => {
  it("only updates the switch and counter from backend snapshots", () => {
    const { card, html, request, props, logic } = screen(initial);
    expect(html).toContain("Chrome");
    expect(html).toContain("0/2");
    expect(html).toContain('aria-checked="false"');
    card.toggle();
    card.install();
    card.check();
    card.importCookies();
    expect(request.mock.calls).toEqual([["enable"], ["install"], ["recheck"], [{ kind: "importCookies" }]]);
    expect(logic.renderVals().browser.on).toBe(false);
    expect(logic.renderVals().browser.steps).toBe(0);
    expect(props.toast).not.toHaveBeenCalled();
    const restarted = screen({ ...initial, agents: installed, browserUse: true, profile: "shared", cookiesReady: true });
    expect(restarted.html).toContain("2/2");
    expect(restarted.html).toContain('aria-checked="true"');
    expect(restarted.card.installDisabled).toBe(true);
    restarted.card.toggle();
    expect(restarted.request).toHaveBeenCalledWith("disable");
  });

  it("shows a partial registration per client and allows repair", () => {
    const partial = { ...initial, agents: { ...installed, codex: false }, npxAvailable: false };
    const { card, html } = screen(partial);
    expect(html).toContain("Claude Code jest · Codex brak · Gemini jest");
    expect(html).toContain("Brak npx");
    expect(card.installDisabled).toBe(false);
    expect(card.steps).toBe(0);
    expect(screen({ ...initial, agents: installed }).card.steps).toBe(1);
    expect(screen({ ...partial, profile: "shared", cookiesReady: true }).card.steps).toBe(1);
  });

  it("keeps sign-in private until explicit sharing and never claims a login", () => {
    const { card, request, html } = screen(initial);
    expect(html).toContain("Importuj");
    expect(html).not.toContain("Zaimportowano");
    card.signIn();
    expect(request).toHaveBeenCalledWith("signIn");
    expect(screen({ ...initial, browserUse: true }).card.signInDisabled).toBe(true);
    expect(screen({ ...initial, browserUse: true }).card.importCookiesDisabled).toBe(true);
    const during = screen({ ...initial, profile: "signingIn" });
    expect(during.card.toggleDisabled && during.card.signInDisabled && during.card.importCookiesDisabled).toBe(true);
    const retry = screen({ ...initial, profile: "incomplete" });
    expect(retry.card.toggleDisabled).toBe(true);
    retry.card.signIn();
    expect(retry.request).toHaveBeenCalledWith("signIn");
    const pending = screen({ ...initial, profile: "pending" });
    expect(pending.card.steps).toBe(0);
    expect(pending.card.toggleDisabled).toBe(true);
    pending.card.signIn();
    expect(pending.request).toHaveBeenCalledWith("share");
  });

  it("lists discovered source profiles, Desk profiles, unavailable reason, and limits", () => {
    const toggle = vi.fn();
    const withProfiles: AgentBrowserStatus = {
      ...initial,
      agents: installed,
      cookiesReady: true,
      profile: "shared",
      platform: "windows",
      defaultProfile: "browseros-default",
      profiles: [
        {
          id: "browseros-default",
          name: "Praca",
          browser: "browseros",
          browserName: "BrowserOS",
          folder: "Default",
          email: "adam@example.com",
          avatar: null,
          extensionCount: 5,
          lastRefreshMs: Date.UTC(2026, 11, 20, 10, 30),
          isDefault: true,
          active: false,
          available: true,
          unavailableReason: null,
          cookiesOnly: false,
        },
        {
          id: "brave-qa",
          name: "QA",
          browser: "brave",
          browserName: "Brave",
          folder: "Profile 1",
          email: null,
          avatar: null,
          extensionCount: 2,
          lastRefreshMs: 0,
          isDefault: false,
          active: false,
          available: false,
          unavailableReason: "Brak przeglądarki Brave.",
          cookiesOnly: false,
        },
      ],
      sourceProfiles: [
        {
          sourceId: "browseros:1:Default",
          browser: "browseros",
          browserName: "BrowserOS",
          folder: "Default",
          name: "Praca",
          email: "adam@example.com",
          avatar: null,
          extensionCount: 5,
          browserInstalled: true,
          locked: false,
          alreadyImported: true,
        },
        {
          sourceId: "chrome:2:Default",
          browser: "chrome",
          browserName: "Chrome",
          folder: "Default",
          name: "Osobisty",
          email: null,
          avatar: null,
          extensionCount: 3,
          browserInstalled: true,
          locked: true,
          alreadyImported: false,
        },
        {
          sourceId: "brave:3:Profile 1",
          browser: "brave",
          browserName: "Brave",
          folder: "Profile 1",
          name: "QA",
          email: null,
          avatar: null,
          extensionCount: 2,
          browserInstalled: false,
          locked: false,
          alreadyImported: false,
        },
      ],
    };

    const { card, html, request } = screen(withProfiles, "pl", false, undefined, {
      selectedIds: ["browseros:1:Default", "chrome:2:Default", "brave:3:Profile 1"],
      toggle,
    });
    expect(html).toContain("2/2");
    expect(html).toContain("BrowserOS");
    expect(html).toContain("Wtyczki: 5");
    expect(html).toContain("2026-12-20 10:30");
    expect(html).toContain("Brak przeglądarki Brave.");
    expect(html).toContain("App-Bound Encryption");
    expect(html).toContain("Chrome 136+");
    expect(html).toContain("Menedżery haseł");
    expect(html).toContain("native messaging");

    // Only the unlocked, installed source profile counts as selected.
    expect(card.importSelectedLabel).toBe("Importuj wybrane (1)");
    card.importSelected();
    card.profiles[0].refresh();
    card.profiles[1].remove();
    expect(card.profiles[1].setDefaultDisabled).toBe(true);
    expect(request.mock.calls).toEqual([
      [{ kind: "importProfiles", sourceIds: ["browseros:1:Default"] }],
      [{ kind: "refreshProfile", profileId: "browseros-default" }],
      [{ kind: "removeProfile", profileId: "brave-qa" }],
    ]);
  });

  it("does not report step 2 ready when the default imported profile is unavailable", () => {
    const unavailableDefault: AgentBrowserStatus = {
      ...initial,
      browser: null,
      agents: installed,
      profile: "incomplete",
      cookiesReady: false,
      defaultProfile: "browseros-neo",
      profiles: [
        {
          id: "browseros-neo",
          name: "Neo",
          browser: "browseros",
          browserName: "BrowserOS neo",
          folder: "Default",
          email: null,
          avatar: null,
          extensionCount: 3,
          lastRefreshMs: 0,
          isDefault: true,
          active: false,
          available: false,
          unavailableReason: "Brak BrowserOS neo.",
          cookiesOnly: false,
        },
        {
          id: "brave-backup",
          name: "Backup",
          browser: "brave",
          browserName: "Brave",
          folder: "Default",
          email: null,
          avatar: null,
          extensionCount: 1,
          lastRefreshMs: 0,
          isDefault: false,
          active: false,
          available: true,
          unavailableReason: null,
          cookiesOnly: false,
        },
      ],
    };
    const { card, html } = screen(unavailableDefault);
    expect(card.cookiesReady).toBe(false);
    expect(card.steps).toBe(1);
    expect(card.toggleDisabled).toBe(true);
    expect(html).toContain("1/2");
    expect(html).toContain("Brak BrowserOS neo.");
    expect(html).not.toContain("Zezwolono na korzystanie z profilu Desk");
  });

  it("does not pretend a failed, unavailable or pending action succeeded", () => {
    const failed = screen(undefined, "pl", false, "Błąd odczytu");
    expect(failed.html).toContain("Błąd odczytu");
    expect(failed.card.toggleDisabled && failed.card.installDisabled && failed.card.importCookiesDisabled).toBe(true);
    expect(screen({ ...initial, browser: null }).card.toggleDisabled).toBe(true);
    const busy = screen(initial, "pl", true);
    expect(busy.card.toggleDisabled && busy.card.installDisabled && busy.card.signInDisabled && busy.card.importCookiesDisabled).toBe(true);
    expect(screen({ ...initial, issue: "DevTools nie odpowiada" }).html).toContain("DevTools nie odpowiada");
  });

  it("renders the English web fixture and forwards the displayed example", async () => {
    const { html, vals, props } = screen(await api.agentBrowserStatus(), "en");
    expect(html).toContain("Web preview");
    expect(html).toContain("Agent uses the browser");
    expect(html).toContain("Import full profiles");
    expect(html).toContain("Password manager extensions");
    vals.browserPrompts[0].copy();
    expect(props.actions.copyBrowserPrompt).toHaveBeenCalledWith(expect.stringContaining("Open github.com"));
    expect(props.toast).not.toHaveBeenCalled();
    await api.agentBrowserApply("install");
    expect(screen(await api.agentBrowserStatus()).card.steps).toBe(1);
    const imported = await api.agentBrowserImportProfiles(["browseros:demo:Default"]);
    expect(imported.changed).toBe(true);
    expect(screen(imported.status).card.steps).toBe(2);
    expect(imported.status.profiles[0].browserName).toBe("BrowserOS");
    const refreshed = await api.agentBrowserRefreshProfile(imported.status.profiles[0].id);
    expect(refreshed.changed).toBe(true);
    const removed = await api.agentBrowserRemoveProfile(imported.status.profiles[0].id);
    expect(removed.status.profiles).toHaveLength(0);
    await api.agentBrowserApply("signIn");
    expect((await api.agentBrowserStatus()).profile).toBe("pending");
    await api.agentBrowserApply("share");
    expect(screen(await api.agentBrowserStatus()).card.steps).toBe(2);
  });
});
