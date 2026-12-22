// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setMicTriggerMode } from "@/lib/voiceDefaults";
import { WakeControls, WakeProvider } from "./wake";

const runtime = vi.hoisted(() => ({
  native: true, lang: "pl" as "pl" | "en", invoke: vi.fn(), navigate: vi.fn(), toast: vi.fn(),
  listen: vi.fn(async (_event: string, _handler: (event: { payload: unknown }) => void) => () => {}),
  freefallOpen: vi.fn(async (_voice?: boolean) => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: runtime.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: runtime.listen }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => runtime.navigate }));
vi.mock("@/lib/api", () => ({ api: { freefallOpen: runtime.freefallOpen }, isTauriRuntime: () => runtime.native }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => runtime.toast }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ locked: false, sessions: [] }) }));
vi.mock("@/state/call", () => ({ useCall: () => ({ state: { phase: "idle" } }) }));
vi.mock("@/state/live", () => ({ useScreenLive: () => ({ state: { phase: "idle" }, fnHold: false }) }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: runtime.lang }) }));

beforeEach(() => { runtime.native = true; runtime.lang = "pl"; vi.clearAllMocks(); });
describe("wake controls", () => {
  it("opening any route alone neither starts capture nor claims that it listens", () => {
    for (const screen of ["Start", "Konta", "Głos"]) {
      const html = renderToStaticMarkup(<WakeProvider><h1>{screen}</h1><WakeControls /></WakeProvider>);
      expect(html).toContain(`<h1>${screen}</h1>`);
      expect(html).toContain("Nasłuch wyłączony");
      expect(html).not.toContain('checked=""');
      expect(html).not.toContain('class="desk-wake-indicator"');
    }
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  it("browser preview disables recording controls and explains why", () => {
    runtime.native = false;
    const html = renderToStaticMarkup(<WakeProvider><WakeControls /></WakeProvider>);
    expect(html).toContain("Podgląd w przeglądarce nie włącza mikrofonu.");
    expect(html).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(runtime.invoke).not.toHaveBeenCalled();
  });

  it("has an English explanation instead of implying a remote assistant hears ambient audio", () => {
    runtime.lang = "en";
    const html = renderToStaticMarkup(<WakeProvider><WakeControls /></WakeProvider>);
    expect(html).toContain("Listening off");
    expect(html).toContain("Audio and ordinary conversations never go to the network.");
    expect(html).toContain("Polish command");
  });

  it("without a continuous conversation, the wake word opens the bar over the system, which listens at once", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    setMicTriggerMode("ptt");
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<WakeProvider><p /></WakeProvider>));
    const heard = () => act(async () => runtime.listen.mock.calls.find(([event]) => event === "voice://wake")![1]({ payload: {} }));
    await heard();
    expect(runtime.freefallOpen).toHaveBeenLastCalledWith(true);
    expect(runtime.toast).not.toHaveBeenCalled();
    runtime.freefallOpen.mockRejectedValueOnce("Pasek nie odpowiada");
    await heard();
    expect(runtime.toast).toHaveBeenCalledWith("Pasek nie odpowiada");
    await act(async () => root.unmount());
  });
});
