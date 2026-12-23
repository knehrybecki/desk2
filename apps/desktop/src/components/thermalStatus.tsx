import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import { THERMAL_KEY, thermalApi, thermalNews, type ThermalStatus } from "@/lib/thermal";

export function useThermal(enabled = true) {
  return useQuery({ queryKey: THERMAL_KEY, queryFn: thermalApi.status, enabled, refetchInterval: 3_000, retry: false });
}

/** Opens Options → Temperatura i kawa. */
export function useHeatSettings() {
  const navigate = useNavigate();
  return () => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "coffee" } as never });
}

/** Says when Desk starts or stops doing something about the heat. */
export function useThermalNews(status: ThermalStatus | null | undefined) {
  const tr = useTr();
  const toast = useToast();
  const openSettings = useHeatSettings();
  const last = useRef<ThermalStatus | null>(null);
  useEffect(() => {
    if (!status) return;
    const text = last.current && thermalNews(last.current, status, tr);
    last.current = status;
    if (text) toast(text, tr("Szczegóły"), openSettings);
    // Only a new reading is news.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
}

/** Lets the work go on after an emergency stop; says why when it is too early. */
export function ResumeButton() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      const status = await thermalApi.resume();
      await qc.cancelQueries({ queryKey: THERMAL_KEY });
      qc.setQueryData(THERMAL_KEY, status);
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };
  return <button type="button" className="heat-resume" disabled={busy} onClick={() => void resume()}>▶ {tr("Wznów")}</button>;
}
