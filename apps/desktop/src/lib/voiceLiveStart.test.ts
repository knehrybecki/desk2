// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_cmd: string, _args?: unknown) => ({ active: "claude" })));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke }));
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));

import { api } from "./api";
import { setLiveModel } from "./voiceDefaults";

beforeEach(() => { localStorage.clear(); invoke.mockClear(); });

it("every live conversation with Claude starts on the chosen model", async () => {
  await api.voiceLiveStart("claude", "/rozmowy");
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "claude", cwd: "/rozmowy", model: "opus" });
  setLiveModel("sonnet");
  await api.voiceLiveStart("claude");
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "claude", model: "sonnet" });
});

it("other assistants do not get a Claude model", async () => {
  await api.voiceLiveStart("codex", "/rozmowy");
  expect(invoke).toHaveBeenLastCalledWith("voice_live_start", { provider: "codex", cwd: "/rozmowy" });
});
