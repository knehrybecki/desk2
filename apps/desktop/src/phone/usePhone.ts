import { useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatStore, Thread } from "@/lib/chatStore";
import type { KeptChats } from "@/lib/keptChats";
import type { MessageQueue } from "@/lib/messageQueue";
import type { TeamChannel } from "@/lib/teamChannel";
import { isTauriRuntime } from "@/lib/api";
import { programStatuses } from "@/lib/programStatus";
import { useTr } from "@/dc/useTr";
import { useFlowRuns } from "@/routes/flow/flowData";
import { flowSessions } from "@/routes/flow/flowModel";
import { buildSesModel, type SessionThreadOverride } from "@/routes/sessionsModel";
import { sessionOverrides } from "@/lib/sessionOverrides";
import { useDesk } from "@/state/deskContext";
import { currentClaudeAccount, pickedAccountLayout } from "@/state/accountPick";
import { useOnboardingStatus } from "@/state/onboarding";
import { useWorktreeDisk } from "@/lib/worktreeDisk";
import { PhoneBridge, type PhoneAskAction, type PhoneDesk } from "./bridge";

/** The main window answers the paired phones: they show and continue the same conversations. */
export function usePhone(parts: { store: ChatStore; kept: KeptChats; queue: MessageQueue; team: TeamChannel }) {
  const { store, kept, queue, team } = parts;
  const qc = useQueryClient();
  const tr = useTr();
  const desk = useDesk();
  const { data: runs } = useFlowRuns();
  const { disks } = useWorktreeDisk();
  const named = useOnboardingStatus(isTauriRuntime()).data?.state.ownerName?.trim();
  const now = useRef<() => PhoneDesk>(null!);
  now.current = () => {
    const { sessions, hiddenSessions, layout, agents, accounts, projects, home, states, branches, dirtyCounts } = desk;
    const flows = flowSessions(runs ?? []);
    return {
      sessions, hiddenSessions, layout, agents, accounts, projects, home, flows, tr, owner: named || desk.ownerFirstName,
      switchAccount: desk.switchAccount,
      keepAccount: async (path, account) => {
        const picked = pickedAccountLayout(layout ?? {}, path, account, currentClaudeAccount(layout ?? {}, path, accounts));
        if (picked) await desk.updateLayout(picked);
      },
      model: () => {
        const threads: Thread[] = store.getSnapshot();
        const threadOverrides: Map<string, SessionThreadOverride> = sessionOverrides(threads, agents);
        return layout && buildSesModel({
          projects, sessions, hidden: hiddenSessions, states, branches, dirtyCounts, layout, now: Date.now(), accounts,
          programs: programStatuses.getSnapshot(), threadOverrides, flows, disks, tr,
        });
      },
    };
  };
  const bridge = useMemo(() => new PhoneBridge({ store, kept, queue, team, qc, desk: () => now.current() }), [store, kept, queue, team, qc]);

  useEffect(() => {
    if (!isTauriRuntime() || getCurrentWebview().label !== "main") return;
    let off: (() => void) | undefined;
    let dead = false;
    void listen<{ id: number; ask: PhoneAskAction }>("phone://ask", ({ payload: { id, ask } }) => {
      void bridge.answer(ask).then(
        (ok) => invoke("phone_answer", { id, ok: ok ?? null }),
        (e) => invoke("phone_answer", { id, error: e instanceof Error ? e.message : String(e) }),
      ).catch(() => {});
    }, { target: "main" }).then((fn) => (dead ? fn() : (off = fn)));
    return () => {
      dead = true;
      off?.();
    };
  }, [bridge]);
  return bridge;
}
