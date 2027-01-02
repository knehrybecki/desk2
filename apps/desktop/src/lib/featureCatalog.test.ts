import { describe, expect, it } from "vitest";
import {
  evaluateBrakeDemo,
  FEATURE_CATALOG,
  FEATURE_CATEGORIES,
  featureCounts,
  filterFeatures,
  LATEST_FEATURE_VERSION,
  type FeatureRuntimeContext,
} from "./featureCatalog";
import { OPTION_KEYS } from "./keys";
import { SCREEN_ROUTE } from "./nav";
import { OPTION_GROUPS } from "./optionTabs";
import { SETTING_ROWS } from "./settingsIndex";

const BASE_CTX: FeatureRuntimeContext = {
  isMac: true,
  gesturesEnabled: false,
  autoCleanupEnabled: false,
  lazyMcpEnabled: true,
  layout: { mcpEnabled: true, computerUse: true } as FeatureRuntimeContext["layout"],
  screenPerms: { supported: true, accessibility: true, screenRecording: true },
  hasRemotePeers: false,
  hasPhonePaired: false,
};

describe("featureCatalog contract", () => {
  it("has unique IDs and covers all 5 categories", () => {
    const ids = FEATURE_CATALOG.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const cat of FEATURE_CATEGORIES) {
      expect(FEATURE_CATALOG.some((f) => f.category === cat.id), cat.id).toBe(true);
    }
  });

  it("points only to real OPTION_GROUPS tabs, SETTING_ROWS ids, SCREEN_ROUTE screens and OPTION_KEYS shortcuts", () => {
    const validTabs = new Set<string>(OPTION_GROUPS.flatMap((g) => g.items.map(([id]) => id)));
    const validRowsByTab = new Map<string, Set<string>>();
    for (const r of SETTING_ROWS) {
      const set = validRowsByTab.get(r.tab) ?? new Set<string>();
      set.add(r.id);
      validRowsByTab.set(r.tab, set);
    }
    const validKeys = new Set<string>(OPTION_KEYS.map(([id]) => id));

    for (const f of FEATURE_CATALOG) {
      if (f.settingLink) {
        expect(validTabs.has(f.settingLink.tab), `${f.id}.settingLink.tab`).toBe(true);
        if (f.settingLink.row) {
          expect(validRowsByTab.get(f.settingLink.tab)?.has(f.settingLink.row), `${f.id}.settingLink.row`).toBe(true);
        }
      }
      if (f.tryAction.kind === "setting") {
        expect(validTabs.has(f.tryAction.tab), `${f.id}.tryAction.tab`).toBe(true);
        if (f.tryAction.row) {
          expect(validRowsByTab.get(f.tryAction.tab)?.has(f.tryAction.row), `${f.id}.tryAction.row`).toBe(true);
        }
      }
      if (f.tryAction.kind === "navigate") {
        expect(Object.hasOwn(SCREEN_ROUTE, f.tryAction.screen), `${f.id}.tryAction.screen`).toBe(true);
      }
      if (f.shortcut && "keyId" in f.shortcut) {
        expect(validKeys.has(f.shortcut.keyId), `${f.id}.shortcut.keyId`).toBe(true);
      }
    }
  });

  it("has non-empty Polish and English copy for every category and feature", () => {
    for (const c of FEATURE_CATEGORIES) {
      expect(c.title.pl.trim().length, `${c.id}.pl`).toBeGreaterThan(0);
      expect(c.title.en.trim().length, `${c.id}.en`).toBeGreaterThan(0);
    }
    for (const f of FEATURE_CATALOG) {
      expect(f.title.pl.trim().length, `${f.id}.title.pl`).toBeGreaterThan(0);
      expect(f.title.en.trim().length, `${f.id}.title.en`).toBeGreaterThan(0);
      expect(f.summary.pl.trim().length, `${f.id}.summary.pl`).toBeGreaterThan(0);
      expect(f.summary.en.trim().length, `${f.id}.summary.en`).toBeGreaterThan(0);
    }
  });

  it("reports honest platform and permission states", () => {
    const replays = FEATURE_CATALOG.find((f) => f.id === "replays")!;
    expect(replays.resolveStatus({ ...BASE_CTX, isMac: true })).toBe("enabled");
    expect(replays.resolveStatus({ ...BASE_CTX, isMac: false, screenPerms: { supported: false, accessibility: false, screenRecording: false } })).toBe("disabled");

    const liveScreen = FEATURE_CATALOG.find((f) => f.id === "live-screen")!;
    expect(
      liveScreen.resolveStatus({
        ...BASE_CTX,
        isMac: true,
        screenPerms: { supported: true, accessibility: false, screenRecording: true },
      }),
    ).toBe("needs-permission");
  });

  it("filters without Polish diacritics and tracks latest-version counts", () => {
    const found = filterFeatures(FEATURE_CATALOG, BASE_CTX, {
      query: "posprzataj",
      filter: "all",
      category: "all",
      lang: "pl",
    });
    expect(found.map((f) => f.id)).toEqual(["sessions-cleanup"]);

    const counts = featureCounts(FEATURE_CATALOG, BASE_CTX);
    expect(counts.all).toBe(FEATURE_CATALOG.length);
    expect(counts.newLatest).toBe(FEATURE_CATALOG.filter((f) => f.since === LATEST_FEATURE_VERSION).length);
    expect(counts.newLatest).toBeGreaterThanOrEqual(5);
  });

  it("evaluates destructive vs safe commands locally in the Safety Brake sandbox", () => {
    expect(evaluateBrakeDemo("rm -rf ~/projekty/sklep", "pl").blocked).toBe(true);
    expect(evaluateBrakeDemo("git push --force origin main", "en").blocked).toBe(true);
    expect(evaluateBrakeDemo("pnpm exec vitest run src/lib/nav.test.ts", "pl").blocked).toBe(false);
  });
});
