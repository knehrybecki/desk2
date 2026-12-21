import type { Screen } from "@/lib/nav";
import type { MessageKey } from "@/i18n";
import { useT } from "@/state/prefs";

/** Screens that are redesigned in a later stage (Rozmowy, Pliki, Przegląd, Głos, Serwery, Docker). */
export function PlaceholderView({ screen }: { screen: Screen }) {
  const t = useT();
  return (
    <div className="scr stage-bg">
      <div className="page view-fade">
        <h1 className="hero-title">{t(`nav.${screen}` as MessageKey)}</h1>
        <p className="muted">{t("native.unavailable")}</p>
      </div>
    </div>
  );
}
