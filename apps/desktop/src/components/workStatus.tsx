import { useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import { WORK_KEY, fill, kindName, openWorkPanel, reasonText, timeText, workApi, type WorkStatus } from "@/lib/work";
import { useChats } from "@/state/chats";
import { ChatsCoreContext } from "@/state/chatsCoreContext";

/** `fresh`: also what runs right now, for the open panel. */
export function useWork(enabled = true, fresh = false) {
  return useQuery({ queryKey: [...WORK_KEY, fresh], queryFn: () => workApi.status(fresh), enabled, refetchInterval: fresh ? 2_000 : 3_000, retry: false });
}

/** Opens Options → Płynna praca. */
export function useWorkSettings() {
  const navigate = useNavigate();
  return () => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "smooth" } as never });
}

/** "I need the power" and back. */
export function usePower() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  return async (on: boolean) => {
    try {
      await workApi.power(on);
      await qc.invalidateQueries({ queryKey: WORK_KEY });
      toast(tr(on ? "Moc jest dla Ciebie. Ciężkie zadania zwalniają." : "Zadania wracają do zwykłej pracy."));
    } catch (e) {
      toast(String(e));
    }
  };
}

export function PowerButton({ power, small }: { power: number | null; small?: boolean }) {
  const tr = useTr();
  const set = usePower();
  const on = power !== null;
  return (
    <button type="button" className={`${small ? "btn-sm " : ""}${on ? "btn-ghost" : "btn-primary"}`} onClick={() => void set(!on)}>
      {tr(on ? "Przywróć zwykłą pracę" : "Potrzebuję mocy")}
    </button>
  );
}

export function usePowerHint(work: Pick<WorkStatus, "power" | "queue">): string {
  const tr = useTr();
  if (work.power !== null) return fill(tr("Samo wróci za {time}, jeśli o tym zapomnisz."), { time: timeText(work.power) });
  return tr(work.queue ? "Wstrzyma nowe ciężkie zadania i spowolni te, które trwają." : "Spowolni to, co działa w sesjach.");
}

/** The row under a session whose build or test suite waits its turn, by its slug. */
export interface QueuedRow { text: string; reason: string; time: string; tip: string; open: () => void }

export function useQueued(enabled: boolean): Record<string, QueuedRow> {
  const tr = useTr();
  // In production ChatProvider provides ChatsCoreContext (zero re-renders on background chat streaming);
  // in tests that partially mock `@/state/chats` with only `useChats`, fall back cleanly.
  const core = useContext(ChatsCoreContext);
  const fallbackThreads = core ? null : useChats().threads;
  const openSettings = useWorkSettings();
  const { data } = useWork(enabled);
  const rows: Record<string, QueuedRow> = {};
  const waiting = data?.waiting ?? [];
  const threads = waiting.length > 0 ? (core ? core.store.getSnapshot() : fallbackThreads ?? []) : [];
  for (const w of waiting) {
    const slug = threads.find(({ meta }) => meta.id === w.owner)?.meta.tile ?? w.owner.replace(/^tile:/, "");
    // The one that waits longest comes first.
    if (rows[slug]) continue;
    const reason = reasonText(w.reason, tr);
    rows[slug] = {
      text: tr(w.kind === "test" ? "Testy czekają:" : "Kompilacja czeka:"),
      reason,
      time: timeText(w.secs),
      tip: `${tr(kindName(w.kind))}: ${reason}. ${tr("Ruszy samo, gdy będzie miejsce.")}`,
      open: () => { if (!openWorkPanel()) openSettings(); },
    };
  }
  return rows;
}
