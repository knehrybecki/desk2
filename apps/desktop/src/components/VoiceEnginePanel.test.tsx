import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { translate } from "@/i18n";
import { VoiceEnginePanel } from "./VoiceEnginePanel";

vi.mock("@/lib/api", () => ({ api: {}, isTauriRuntime: () => true }));
vi.mock("@/state/prefs", () => ({
  usePrefs: () => ({ lang: "pl" }),
  useT: () => (key: Parameters<typeof translate>[1]) => translate("pl", key),
}));

describe("visible TTS engine", () => {
  it("shows the real fallback reason and fix action", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "system", reason: "helper_missing" }} refresh={async () => {}} />);
    expect(html).toContain("Głos systemowy (zapasowy)");
    expect(html).toContain("brakuje pomocnika");
    expect(html).toContain("Sprawdź Reverb ponownie");
  });
  it("labels the model license before offering a complete model download", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "system", reason: "weights_missing" }} refresh={async () => {}} />);
    expect(html).toContain("CC BY-NC 4.0");
    expect(html).toContain("niekomercyjnego");
    expect(html).toContain("Pobierz pełny model Reverb");
  });
  it("does not offer a fake fix while a ready local engine is selected", () => {
    const html = renderToStaticMarkup(<VoiceEnginePanel status={{ engine: "reverb", reason: null }} refresh={async () => {}} />);
    expect(html).toContain("Reverb-TTS");
    expect(html).not.toContain("<button");
  });
});
