import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { VoiceModelInfo } from "@desk2/protocol";
import { translate } from "@/i18n";
import { ReverbDownloadPanel } from "./ReverbDownloadPanel";
vi.mock("@/lib/api", () => ({ api: { voiceModelDownload: vi.fn() }, isTauriRuntime: () => true }));
vi.mock("@/state/prefs", () => ({ usePrefs: () => ({ lang: "pl" }), useT: () => (key: Parameters<typeof translate>[1]) => translate("pl", key) }));
const model: VoiceModelInfo = { id: "reverb", name: "Reverb-TTS", kind: "głos", sizeBytes: 1001636896, recommended: true, state: "missing", progress: 0, error: null };
describe("shared voice screen / first-run Reverb download", () => {
  it("discloses the license and complete decoder before the explicit click", () => {
    const html = renderToStaticMarkup(<ReverbDownloadPanel initial={model} />);
    expect(html).toContain("CC BY-NC 4.0"); expect(html).toContain("niekomercyjnego");
    expect(html).toContain("dekoder"); expect(html).toContain("Pobierz pełny model Reverb");
    expect(html.indexOf("CC BY-NC")).toBeLessThan(html.indexOf("<button"));
  });
  it("shows download progress and pause, or resume after interruption", () => {
    const progress = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, state: "downloading", progress: 42 }} />);
    expect(progress).toContain('value="42"'); expect(progress).toContain("Wstrzymaj pobieranie");
    const paused = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, progress: 42 }} />);
    expect(paused).toContain("Wznów pobieranie");
  });
  it("does not offer fake downloads when already ready", () => {
    const html = renderToStaticMarkup(<ReverbDownloadPanel initial={{ ...model, state: "ready", progress: 100 }} />);
    expect(html).toContain("Gotowy"); expect(html).not.toContain("<button");
  });
});
