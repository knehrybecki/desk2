import type { FlowDef, FlowView } from "@desk2/protocol";
import { Clock } from "lucide-react";
import { useState } from "react";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { useNow } from "./flowData";
import { clockText, dayText, fill, nextAt } from "./flowModel";

/** The hour a workflow starts at by itself: setting it, confirming it again, calling it off. */
export function FlowStart({ view, def, active, busy, act }: { view: FlowView; def: FlowDef; active: boolean; busy: boolean; act: (work: () => Promise<unknown>) => void }) {
  const tr = useTr();
  const now = useNow();
  const { plan } = view;
  const wish = def.startAt;
  const [form, setForm] = useState<{ at: string; daily: boolean } | null>(null);
  const set = (at: string, daily: boolean) => {
    setForm(null);
    act(() => api.flowPlan(view.project, view.id, view.hash, at, daily));
  };
  const cancel = (
    <button type="button" className="btn-ghost" disabled={busy} onClick={() => act(() => api.flowUnplan(view.project, view.id))}>
      {tr("Anuluj start")}
    </button>
  );

  if (plan?.stale)
    return (
      <div className="fl-plan" data-tone="wait">
        <p>{tr("Workflow zmienił się od czasu ustawienia godziny. Sam nie ruszy, dopóki jej nie potwierdzisz.")}</p>
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => set(plan.at, plan.daily)}>
          <Clock size={14} aria-hidden="true" />
          {fill(tr("Potwierdź {n}"), clockText(plan.at))}
        </button>
        {cancel}
      </div>
    );
  if (plan?.nextMs)
    return (
      <div className="fl-plan">
        <Clock size={14} aria-hidden="true" />
        <p>{plan.daily ? fill(tr("Rusza sam codziennie o {n}"), clockText(plan.at)) : fill(tr("Ruszy sam {n}"), dayText(plan.nextMs, now, tr))}</p>
        {cancel}
        {plan.why && <p className="caption muted">{plan.why}</p>}
      </div>
    );
  const missed = plan?.why && (
    <div className="fl-plan" data-tone="wait">
      <p>{plan.why}</p>
    </div>
  );
  // While it works there is nothing to start.
  if (active) return missed || null;
  if (form)
    return (
      <form
        className="fl-plan"
        onSubmit={(e) => {
          e.preventDefault();
          set(form.at, form.daily);
        }}
      >
        <label className="row">
          {tr("Godzina")}
          <input type="time" className="field" required value={form.at} onChange={(e) => setForm({ ...form, at: e.target.value })} />
        </label>
        <label className="row">
          <input type="checkbox" checked={form.daily} onChange={(e) => setForm({ ...form, daily: e.target.checked })} />
          {tr("codziennie")}
        </label>
        <button type="submit" className="btn-ghost" disabled={busy || !form.at}>
          {tr("Ustaw")}
        </button>
        <button type="button" className="btn-ghost" onClick={() => setForm(null)}>
          {tr("Anuluj")}
        </button>
      </form>
    );
  return (
    <>
      {missed}
      {wish && (
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => set(wish.at, wish.daily)}>
          <Clock size={14} aria-hidden="true" />
          {wish.daily ? fill(tr("Uruchamiaj codziennie o {n}"), clockText(wish.at)) : fill(tr("Uruchom {n}"), dayText(nextAt(wish.at, now), now, tr))}
        </button>
      )}
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => setForm(wish ?? { at: plan?.at ?? "23:00", daily: plan?.daily ?? false })}>
        {!wish && <Clock size={14} aria-hidden="true" />}
        {tr("O godzinie…")}
      </button>
    </>
  );
}
