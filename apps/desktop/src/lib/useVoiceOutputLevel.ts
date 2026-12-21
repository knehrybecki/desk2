import { useEffect, useState } from "react";
import { clampAudioLevel, type VoiceOutputLevelEvent } from "@desk2/protocol";
import { api } from "./api";

export function useVoiceOutputLevel(source: VoiceOutputLevelEvent["source"], enabled = true): number | null {
  const [meter, setMeter] = useState<{ source: VoiceOutputLevelEvent["source"]; level: number } | null>(null);
  useEffect(() => {
    setMeter(null);
    if (!enabled) return;
    let active = true;
    let streamId = 0;
    let unlisten: (() => void) | undefined;
    void api.onVoiceOutputLevel((event) => {
      if (!active || event.source !== source || event.streamId < streamId) return;
      streamId = event.streamId;
      setMeter(event.level === null ? null : { source, level: clampAudioLevel(event.level) });
    }).then((off) => {
      if (active) unlisten = off;
      else off();
    }).catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [source, enabled]);
  return enabled && meter?.source === source ? meter.level : null;
}
