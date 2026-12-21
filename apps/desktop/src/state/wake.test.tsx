import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WakeControls, WakeProvider } from "./wake";

const runtime = vi.hoisted(() => ({ native: true, lang: "pl" as "pl" | "en", invoke: vi.fn(), navigate: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: runtime.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => runtime.navigate }));
vi.mock("@/lib/api", () => ({ api: {}, isTauriRuntime: () => runtime.native }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ locked: false }) }));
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
});
