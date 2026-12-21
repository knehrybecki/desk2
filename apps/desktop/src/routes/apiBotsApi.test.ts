import { beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ native: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixture.invoke }));
vi.mock("@/lib/runtime", () => ({ isTauriRuntime: () => fixture.native }));
import { apiBotCommand, apiBotsSnapshot, profileAgents } from "./apiBotsApi";
import { buildProfile, type ApiSnapshot } from "./apiBotsModel";

describe("API-bot runtime boundary", () => {
  beforeEach(() => { fixture.native = false; fixture.invoke.mockReset(); });
  it("browser preview has no fake keys, profiles or requests", async () => {
    const data = await apiBotsSnapshot();
    expect(data.profiles).toEqual([]);
    expect(data.credentials).toEqual([]);
    await expect(apiBotCommand("api_bots_save")).rejects.toThrow("Podgląd nie wysyła");
    expect(fixture.invoke).not.toHaveBeenCalled();
  });
  it("native metadata uses the declared IPC without reading keys in JS", async () => {
    fixture.native = true;
    fixture.invoke.mockResolvedValue({ profiles: [], credentials: [] });
    await apiBotsSnapshot();
    expect(fixture.invoke).toHaveBeenCalledWith("api_bots_snapshot", {});
  });
  it("workflow and bots show only enabled explicitly configured profiles", () => {
    const profile = { id: "fixture", ...buildProfile({ name: "Analiza", provider: "anthropic", credentialId: "api-fixture", model: "fixture", budgetUsd: 500, inputRate: 3, outputRate: 15 }) };
    const data: ApiSnapshot = { profiles: [profile, { ...profile, id: "off", enabled: false }], credentials: [], costs: [], web: { enabled: false, dailyLimit: 10 }, tickets: [] };
    expect(profileAgents(data).map(p => p.id)).toEqual(["api:fixture"]);
    expect(profileAgents()).toEqual([]);
  });
});
