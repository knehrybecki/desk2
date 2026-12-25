import { describe, expect, it, vi } from "vitest";
import type { SessionInfo, UpdateCheckResult } from "@desk2/protocol";
import type { UpdateProgress } from "@/lib/updateProgress";
import { Component as OptionsLogic, RELEASES_URL } from "./options.logic";
import logicSrc from "./options.logic.ts?raw";
import tplSrc from "./options.tpl.html?raw";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeOptions(overrides: {
  checkUpdate?: () => Promise<UpdateCheckResult>;
  installUpdate?: (version: string, onProgress?: (p: UpdateProgress) => void) => Promise<void>;
  listSessions?: () => Promise<SessionInfo[]>;
  openExternal?: (url: string) => void;
  sessions?: SessionInfo[];
  hiddenSessions?: SessionInfo[];
  isDev?: boolean;
} = {}) {
  const toast = vi.fn();
  const checkUpdate = vi.fn(overrides.checkUpdate ?? (async () => ({ status: "upToDate" } as UpdateCheckResult)));
  const installUpdate = vi.fn(overrides.installUpdate ?? (async () => {}));
  const listSessions = overrides.listSessions ? vi.fn(overrides.listSessions) : undefined;
  const openExternal = vi.fn(overrides.openExternal ?? (() => {}));
  const inst = new OptionsLogic({
    tab: "updates",
    version: "2.0.0-alpha.1",
    isDev: overrides.isDev ?? false,
    supportDir: "/tmp/desk-test",
    tmuxSocket: "desk",
    layout: {},
    sessions: overrides.sessions ?? [],
    hiddenSessions: overrides.hiddenSessions ?? [],
    actions: {
      checkUpdate,
      installUpdate,
      listSessions,
      openExternal,
      setKey: vi.fn(),
      addAgent: vi.fn(),
      installAgent: vi.fn(),
      setAutostart: vi.fn(),
      addFolder: vi.fn(),
      removeFolder: vi.fn(),
      revokeCoffee: vi.fn(),
      patchLayout: vi.fn(),
      toggleDropdown: vi.fn(),
      copy: vi.fn(),
    },
    toast,
    go: vi.fn(),
    tr: (s: string) => s,
  });
  return { inst, toast, checkUpdate, installUpdate, listSessions, openExternal };
}

describe("Options update section states", () => {
  it("starts idle without any mock changelog and never checks automatically", () => {
    const { inst, checkUpdate } = makeOptions();
    const vals = inst.renderVals() as Record<string, unknown>;
    expect(checkUpdate).not.toHaveBeenCalled();
    expect(vals.checking).toBe(false);
    expect(vals.available).toBe(false);
    expect(vals.upToDate).toBe(false);
    expect(vals.unavailable).toBe(false);
    expect(vals.installing).toBe(false);
    expect(vals.canCheck).toBe(true);
    expect(vals.changes).toBeUndefined();
    expect(vals.notesLines).toEqual([]);
  });

  it("removes OPTION_UPDATES mock changelog and gh CLI copy from options source/template", () => {
    expect(logicSrc).not.toContain("OPTION_UPDATES");
    expect(logicSrc).not.toContain("Widok sesji i czatu w jednym oknie.");
    expect(tplSrc).not.toContain("przez GitHub CLI");
    expect(tplSrc).not.toContain("Historia zmian");
  });

  it("enters checking state while request is pending and ignores duplicate clicks", async () => {
    const d = deferred<UpdateCheckResult>();
    const { inst, checkUpdate } = makeOptions({ checkUpdate: () => d.promise });

    const first = (inst.renderVals().checkUpdates as () => Promise<void>)();
    const during = inst.renderVals() as Record<string, unknown>;
    expect(during.checking).toBe(true);
    expect(during.checkLabel).toBe("sprawdzam…");
    expect(during.upToDate).toBe(false);
    expect(during.available).toBe(false);
    expect(during.unavailable).toBe(false);

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    expect(checkUpdate).toHaveBeenCalledTimes(1);

    d.resolve({ status: "upToDate" });
    await first;
    expect(inst.renderVals().checking).toBe(false);
    expect(inst.renderVals().upToDate).toBe(true);
  });

  it("shows real version and release notes in available state without auto-installing", async () => {
    const { inst, installUpdate } = makeOptions({
      checkUpdate: async () => ({
        status: "available",
        version: "2.0.0-alpha.2",
        url: "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.2",
        notes: "First real note\n\nSecond real note",
        pubDate: "2026-12-20T12:00:00Z",
        installable: true,
        manualReason: null,
      }),
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    const vals = inst.renderVals() as Record<string, unknown>;
    expect(vals.available).toBe(true);
    expect(vals.foundVersion).toBe("2.0.0-alpha.2");
    expect(vals.foundDate).toBe("2026-12-20T12:00:00Z");
    expect(vals.hasNotes).toBe(true);
    expect(vals.notesLines).toEqual(["First real note", "Second real note"]);
    expect(vals.canInstall).toBe(true);
    expect(vals.needsManualDownload).toBe(false);
    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("requires confirmation listing running agent sessions before installing", async () => {
    const sessions: SessionInfo[] = [
      { slug: "acme-1234", path: "/Users/dev/acme-crm", agent: "claude", instance: 0 },
      { slug: "shop-codex-5678", path: "/Users/dev/shop", agent: "codex", instance: 0 },
    ];
    const d = deferred<void>();
    const { inst, installUpdate } = makeOptions({
      sessions,
      checkUpdate: async () => ({
        status: "available",
        version: "2.0.0-alpha.2",
        url: "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.2",
        notes: "Bug fixes",
        pubDate: null,
        installable: true,
        manualReason: null,
      }),
      installUpdate: () => d.promise,
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    await (inst.renderVals().installUpdate as () => Promise<void>)();

    expect(installUpdate).not.toHaveBeenCalled();
    const confirming = inst.renderVals() as unknown as {
      confirming: boolean;
      confirmSessions: { slug: string; label: string }[];
      cancelInstall: () => void;
      confirmInstall: () => Promise<void>;
    };
    expect(confirming.confirming).toBe(true);
    expect(confirming.confirmSessions.map((s) => s.slug)).toEqual(["acme-1234", "shop-codex-5678"]);
    expect(confirming.confirmSessions[0].label).toContain("Claude Code");
    expect(confirming.confirmSessions[0].label).toContain("acme-crm");
    expect(confirming.confirmSessions[1].label).toContain("Codex");
    expect(confirming.confirmSessions[1].label).toContain("shop");

    confirming.cancelInstall();
    expect(inst.renderVals().confirming).toBe(false);
    expect(inst.renderVals().available).toBe(true);
    expect(installUpdate).not.toHaveBeenCalled();

    await (inst.renderVals().installUpdate as () => Promise<void>)();
    const pendingInstall = (inst.renderVals().confirmInstall as () => Promise<void>)();
    expect(installUpdate).toHaveBeenCalledWith("2.0.0-alpha.2", expect.any(Function));
    expect(inst.renderVals().installing).toBe(true);
    expect(inst.renderVals().installLabel).toBe("Pobieram…");

    d.resolve();
    await pendingInstall;
  });

  it("requires confirmation for hidden running sessions even when no tiles are visible", async () => {
    const hiddenSessions: SessionInfo[] = [
      { slug: "hidden-claude-1", path: "/Users/dev/secret-app", agent: "claude", instance: 0 },
    ];
    const { inst, installUpdate } = makeOptions({
      sessions: [],
      hiddenSessions,
      checkUpdate: async () => ({
        status: "available",
        version: "2.0.0-alpha.2",
        url: "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.2",
        notes: "Bug fixes",
        pubDate: null,
        installable: true,
        manualReason: null,
      }),
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    await (inst.renderVals().installUpdate as () => Promise<void>)();

    expect(installUpdate).not.toHaveBeenCalled();
    const confirming = inst.renderVals() as unknown as {
      confirming: boolean;
      confirmSessions: { slug: string; label: string }[];
    };
    expect(confirming.confirming).toBe(true);
    expect(confirming.confirmSessions.map((s) => s.slug)).toEqual(["hidden-claude-1"]);
    expect(confirming.confirmSessions[0].label).toContain("secret-app");
  });

  it("refreshes the full session list from backend and falls back to visible + hidden on error", async () => {
    const visible: SessionInfo = { slug: "vis-1", path: "/Users/dev/vis", agent: "claude", instance: 0 };
    const hidden: SessionInfo = { slug: "hid-2", path: "/Users/dev/hid", agent: "codex", instance: 0 };
    const backendOnly: SessionInfo = { slug: "tmux-3", path: "/Users/dev/bg", agent: "gemini", instance: 0 };
    const avail: UpdateCheckResult = {
      status: "available",
      version: "2.0.0-alpha.2",
      url: "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.2",
      notes: null,
      pubDate: null,
      installable: true,
      manualReason: null,
    };

    const withBackend = makeOptions({
      sessions: [visible],
      hiddenSessions: [hidden],
      listSessions: async () => [visible, hidden, backendOnly],
      checkUpdate: async () => avail,
    });
    await (withBackend.inst.renderVals().checkUpdates as () => Promise<void>)();
    await (withBackend.inst.renderVals().installUpdate as () => Promise<void>)();
    expect(withBackend.listSessions).toHaveBeenCalledTimes(1);
    expect(withBackend.installUpdate).not.toHaveBeenCalled();
    const backendConfirm = withBackend.inst.renderVals() as unknown as {
      confirming: boolean;
      confirmSessions: { slug: string; label: string }[];
    };
    expect(backendConfirm.confirming).toBe(true);
    expect(backendConfirm.confirmSessions.map((s) => s.slug)).toEqual(["vis-1", "hid-2", "tmux-3"]);

    const withFailure = makeOptions({
      sessions: [visible],
      hiddenSessions: [visible, hidden],
      listSessions: async () => {
        throw new Error("backend busy");
      },
      checkUpdate: async () => avail,
    });
    await (withFailure.inst.renderVals().checkUpdates as () => Promise<void>)();
    await (withFailure.inst.renderVals().installUpdate as () => Promise<void>)();
    expect(withFailure.installUpdate).not.toHaveBeenCalled();
    const fallbackConfirm = withFailure.inst.renderVals() as unknown as {
      confirming: boolean;
      confirmSessions: { slug: string; label: string }[];
    };
    expect(fallbackConfirm.confirming).toBe(true);
    expect(fallbackConfirm.confirmSessions.map((s) => s.slug)).toEqual(["vis-1", "hid-2"]);
  });

  it("enters installing state directly when no sessions are running and recovers on error", async () => {
    const d = deferred<void>();
    const { inst, installUpdate, toast } = makeOptions({
      sessions: [],
      checkUpdate: async () => ({
        status: "available",
        version: "2.0.0-alpha.3",
        url: "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.3",
        notes: null,
        pubDate: null,
        installable: true,
        manualReason: null,
      }),
      installUpdate: () => d.promise,
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    expect(inst.renderVals().noNotes).toBe(true);

    const pending = (inst.renderVals().installUpdate as () => Promise<void>)();
    expect(inst.renderVals().installing).toBe(true);
    expect(inst.renderVals().canCheck).toBe(false);
    expect(installUpdate).toHaveBeenCalledTimes(1);

    d.reject(new Error("signature verification failed"));
    await pending;
    expect(inst.renderVals().installing).toBe(false);
    expect(inst.renderVals().available).toBe(true);
    expect(toast).toHaveBeenCalledWith("Error: signature verification failed");
  });

  it("asks about running sessions above the release notes, where the click was", () => {
    const question = tplSrc.indexOf('value="{{confirming}}"');
    expect(question).toBeGreaterThan(-1);
    expect(question).toBeLessThan(tplSrc.indexOf('value="{{hasNotes}}"'));
    expect(tplSrc).toContain('ref="{{confirmRef}}"');
  });

  it("hides the install button while the question about sessions is open", async () => {
    const { inst } = makeOptions({
      sessions: [{ slug: "acme-1", path: "/Users/dev/acme", agent: "claude", instance: 0 }],
      checkUpdate: async () => ({ status: "available", version: "2.0.7", url: "https://example.test", notes: null, pubDate: null, installable: true, manualReason: null }),
    });
    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    expect(inst.renderVals().showInstall).toBe(true);
    await (inst.renderVals().installUpdate as () => Promise<void>)();
    expect(inst.renderVals().showInstall).toBe(false);
    (inst.renderVals().cancelInstall as () => void)();
    expect(inst.renderVals().showInstall).toBe(true);
  });

  it("shows how much of the update is downloaded, then that it installs", async () => {
    const d = deferred<void>();
    let report!: (p: UpdateProgress) => void;
    const { inst } = makeOptions({
      checkUpdate: async () => ({ status: "available", version: "2.0.7", url: "https://example.test", notes: null, pubDate: null, installable: true, manualReason: null }),
      installUpdate: (_v, onProgress) => { report = onProgress!; return d.promise; },
    });
    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    const pending = (inst.renderVals().installUpdate as () => Promise<void>)();
    report({ downloaded: 50_000_000, total: 200_000_000, finished: false });
    expect(inst.renderVals()).toMatchObject({ installLabel: "Pobieram… 25%", updWidth: "25%", updPercent: 25, updSize: "50.0 / 200.0 MB" });
    report({ downloaded: 7_500_000, total: null, finished: false });
    expect(inst.renderVals()).toMatchObject({ installLabel: "Pobieram…", updWidth: "100%", updPercent: undefined, updSize: "7.5 MB" });
    report({ downloaded: 200_000_000, total: 200_000_000, finished: true });
    expect(inst.renderVals()).toMatchObject({ installLabel: "Instaluję…", updWidth: "100%" });
    d.reject(new Error("offline"));
    await pending;
    expect(inst.renderVals()).toMatchObject({ installing: false, updSize: "" });
  });

  it("shows honest manual download link when in-place install is unsupported (e.g. Linux .deb)", async () => {
    const url = "https://github.com/knehrybecki/desk2/releases/tag/v2.0.0-alpha.2";
    const { inst, installUpdate, openExternal } = makeOptions({
      checkUpdate: async () => ({
        status: "available",
        version: "2.0.0-alpha.2",
        url,
        notes: "Linux release notes",
        pubDate: null,
        installable: false,
        manualReason: "Instalacja .deb nie wspiera aktualizacji w miejscu.",
      }),
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    const vals = inst.renderVals() as unknown as {
      canInstall: boolean;
      needsManualDownload: boolean;
      manualReason: string;
      downloadUrl: string;
      openReleases: (e?: { preventDefault?: () => void }) => void;
      installUpdate: () => Promise<void>;
    };
    expect(vals.canInstall).toBe(false);
    expect(vals.needsManualDownload).toBe(true);
    expect(vals.manualReason).toContain(".deb");
    expect(vals.downloadUrl).toBe(url);

    await vals.installUpdate();
    expect(installUpdate).not.toHaveBeenCalled();

    const preventDefault = vi.fn();
    vals.openReleases({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith(url);
  });

  it("shows upToDate state only when backend confirms upToDate", async () => {
    const { inst } = makeOptions({
      checkUpdate: async () => ({ status: "upToDate" }),
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    const vals = inst.renderVals() as Record<string, unknown>;
    expect(vals.upToDate).toBe(true);
    expect(vals.unavailable).toBe(false);
    expect(vals.available).toBe(false);
  });

  it("shows unavailable with exact reason and never fakes upToDate when secret is missing or check rejects", async () => {
    const { inst, openExternal } = makeOptions({
      checkUpdate: async () => ({
        status: "unavailable",
        reason: "Missing TAURI_SIGNING_PRIVATE_KEY in release build.",
        releasesUrl: RELEASES_URL,
      }),
    });

    await (inst.renderVals().checkUpdates as () => Promise<void>)();
    const vals = inst.renderVals() as unknown as {
      unavailable: boolean;
      upToDate: boolean;
      unavailableReason: string;
      releasesUrl: string;
      openReleases: () => void;
    };
    expect(vals.unavailable).toBe(true);
    expect(vals.upToDate).toBe(false);
    expect(vals.unavailableReason).toBe("Missing TAURI_SIGNING_PRIVATE_KEY in release build.");
    expect(vals.releasesUrl).toBe(RELEASES_URL);
    vals.openReleases();
    expect(openExternal).toHaveBeenCalledWith(RELEASES_URL);

    const failing = makeOptions({
      checkUpdate: async () => {
        throw new Error("network unreachable");
      },
    });
    await (failing.inst.renderVals().checkUpdates as () => Promise<void>)();
    expect(failing.inst.renderVals().unavailable).toBe(true);
    expect(failing.inst.renderVals().upToDate).toBe(false);
    expect(failing.inst.renderVals().unavailableReason).toBe("Error: network unreachable");
  });
});
