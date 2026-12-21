import type { VoiceEngineStatus } from "@desk2/protocol";
import { translate, type Lang } from "@/i18n";

export function voiceEngineView(status: VoiceEngineStatus | undefined, lang: Lang) {
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  if (!status) return { label: t("glos.engineChecking"), detail: "", action: null };
  const label =
    status.engine === "reverb"
      ? "Reverb-TTS"
      : status.engine === "piper-pl"
        ? "Piper PL (Gosia)"
        : t(status.engine === "system" ? "glos.engineSystem" : "glos.engineNone");
  const reason = status.reason;
  const key = reason === "helper_missing" ? "glos.engineHelperMissing" : reason === "weights_missing" ? "glos.engineWeightsMissing" : reason === "start_failed" ? "glos.engineFailed" : reason === "unsupported_platform" ? "glos.engineUnsupported" : "glos.engineLocal";
  return { label, detail: t(key), action: reason === "weights_missing" ? "download" : reason === "helper_missing" || reason === "start_failed" ? "retry" : null };
}
