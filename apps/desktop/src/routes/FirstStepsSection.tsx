import { useNavigate } from "@tanstack/react-router";
import { ONBOARDING_ROUTE, onboardingProgress } from "@/lib/onboarding";
import { useOnboardingStatus } from "@/state/onboarding";
import { useT } from "@/state/prefs";
import { useTr } from "@/dc/useTr";

/** Ustawienia → Aplikacja → Pierwsze kroki: what is done and the way back to the wizard. */
export function FirstStepsSection() {
  const t = useT();
  const tr = useTr();
  const navigate = useNavigate();
  const { data } = useOnboardingStatus();
  const progress = data && onboardingProgress(data);
  return (
    <section className="opt-panel" aria-label={t("opt.t.onboarding")}>
      <div className="page">
        <div className="page-head">
          <h1 className="hero-title">{t("opt.t.onboarding")}</h1>
          {progress && <span className="badge mono">{progress.done}/{progress.steps.length}</span>}
        </div>
        <div className="between wrap">
          <span className="muted">{t("onboard.intro")}</span>
          <button type="button" className="btn-ghost" onClick={() => void navigate({ to: ONBOARDING_ROUTE })}>{t("onboard.reopen")}</button>
        </div>
        {progress && (
          <div className="surface list opt-list">
            {progress.steps.map((s) => (
              <div className="between" key={s.id}>
                <span>{t(`onboard.${s.id}`)}</span>
                <span className={s.done ? "t-emerald" : "muted"}>{tr(s.done ? "zrobione" : "do zrobienia")}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
