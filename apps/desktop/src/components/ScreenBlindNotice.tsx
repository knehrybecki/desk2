import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { onboardingApi } from "@/lib/onboardingApi";
import { useTr } from "@/dc/useTr";

type BlindState = { kind: "none" } | { kind: "mac" } | { kind: "reason"; message: string };

/**
 * In a live conversation that should see the screen and does not: why, and the way to fix it.
 * `text`: the reason that is already known. `wanted`: the conversation takes pictures of the screen, so a missing
 * consent shows before the first question.
 */
export function ScreenBlindNotice({ text, wanted = false }: { text?: string | null; wanted?: boolean }) {
  const tr = useTr();
  const [blind, setBlind] = useState<BlindState>({ kind: "none" });
  const ask = wanted || Boolean(text);
  useEffect(() => {
    if (!ask) return setBlind({ kind: "none" });
    let alive = true;
    const look = () =>
      void api
        .screenPermissions()
        .then((p) => {
          if (!alive) return;
          if (!p.supported || p.screenRecording) {
            setBlind({ kind: "none" });
            return;
          }
          const platform = p.platform ?? "macos";
          if (platform === "macos") {
            setBlind({ kind: "mac" });
          } else if (platform === "linux") {
            const wayland = (p.session ?? "").startsWith("wayland");
            setBlind({
              kind: "reason",
              message:
                p.reason ??
                (wayland
                  ? tr("Na Wayland Desk nie widzi ekranu ani nie klika — tylko czyta okna. Przy logowaniu wybierz sesję X11.")
                  : tr("Desk nie może zrobić zrzutu ekranu na X11. Sprawdź połączenie z serwerem X11.")),
            });
          } else {
            setBlind({ kind: "none" });
          }
        })
        .catch(() => {});
    look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, [ask, tr]);

  const macDenied = blind.kind === "mac";
  const why =
    text ||
    (macDenied
      ? tr("Rozmówca nie widzi ekranu: macOS nie dał Deskowi zgody na Nagrywanie ekranu. Włącz ją i uruchom Deska ponownie.")
      : blind.kind === "reason"
        ? blind.message
        : "");
  if (!why) return null;
  return (
    <div className="live-voice-error" role="alert">
      <span>{why}</span>
      {macDenied && (
        <button type="button" className="btn-ghost btn-sm" onClick={() => void onboardingApi.openPermission("screen").catch(() => {})}>
          {tr("Otwórz Ustawienia systemowe")}
        </button>
      )}
    </div>
  );
}
