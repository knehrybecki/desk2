import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_cmd: string, _args?: unknown) => ({ active: "claude" })));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));

import { api } from "./api";
import { setLiveModel, setLiveScreen } from "./voiceDefaults";

beforeEach(() => { localStorage.clear(); invoke.mockClear(); });

it("every live conversation with Claude starts on the chosen model", async () => {
  await api.voiceLiveStart("claude", undefined, "seschat:a");
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "claude", chat: "seschat:a", model: "opus", screen: true });
  expect(api.voiceLiveChat()).toBe("seschat:a");
  setLiveModel("sonnet");
  await api.voiceLiveStart("claude");
  expect(api.voiceLiveChat()).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "claude", model: "sonnet", screen: true });
});

it("other assistants do not get a Claude model", async () => {
  await api.voiceLiveStart("codex", "/rozmowy");
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "codex", cwd: "/rozmowy", screen: true });
});

it("the switch of the screen reaches every assistant", async () => {
  setLiveScreen(false);
  for (const provider of ["claude", "codex", "gemini"]) {
    await api.voiceLiveStart(provider);
    expect(invoke.mock.lastCall?.[1], provider).toMatchObject({ provider, screen: false });
  }
});
