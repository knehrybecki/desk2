import { useRef } from "react";
import { ComposerCaption as Caption, ComposerLight as Light, type LightState, type LiveState } from "@desk2/ui";
import { api } from "@/lib/api";
import { LiveLevel, nextCaption, type LiveCaption } from "@/lib/liveStage";
export { ComposerWork } from "@desk2/ui";

function levels(voice: "listening" | "speaking") {
  const loudness = new LiveLevel();
  const subscription = voice === "listening"
    ? api.onVoiceLevel((ev) => loudness.heard(ev.muted ? 0 : ev.level, performance.now()))
    : api.onVoiceOutputLevel((ev) => loudness.played(ev.level, performance.now()));
  const stop = subscription.catch(() => undefined);
  return {
    at: (now: number) => loudness.at(voice, now),
    dispose: () => { void stop.then((off) => off?.()); },
  };
}

export function ComposerLight({ state }: { state: LightState }) {
  return <Light state={state} levels={levels} />;
}

/** The last words of a live conversation. A note about the state ("Słucham, mów teraz") does not wipe them out. */
export function ComposerCaption({ text, mode }: { text: string; mode: LiveState }) {
  const said = useRef<LiveCaption | null>(null);
  said.current = nextCaption(said.current, { text, mode });
  return <Caption text={said.current?.text} />;
}
