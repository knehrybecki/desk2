import { DictationOverlay } from "@desk2/ui";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { useDeskLocked } from "@/components/lockContext";
import { dictationLook } from "@/lib/dictation";
import { useHoldInBar } from "@/lib/holdPlace";
import { isMac } from "@/lib/platform";
import { useScreenLive } from "@/state/live";

function levels(hear: (level: number) => void): () => void {
  const off = api.onVoiceLevel((ev) => hear(ev.muted ? 0 : ev.level));
  return () => void off.then((stop) => stop()).catch(() => {});
}

/** The overlay of a held Fn and of the dictation, in Desk's window only while the bar over the system does not show it. */
export function FnHoldIndicator() {
  const { fnState, dictationAct } = useScreenLive();
  const locked = useDeskLocked();
  const inBar = useHoldInBar();
  const tr = useTr();
  if (locked || inBar || !fnState) return null;
  const look = dictationLook(fnState, "", isMac(), (text, vars = {}) => tr(text).replace(/\{(\w+)\}/g, (slot, name) => String(vars[name] ?? slot)));
  return (
    <div className="fn-hold" data-fn-hold="">
      <DictationOverlay host="pill" look={look} levels={levels} onAct={dictationAct} />
    </div>
  );
}
