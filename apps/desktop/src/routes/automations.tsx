import { useEffect } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { AUTOMATIONS_RUN_EVENT, type BotRun, type BotSpec, type RemoteDevice } from "@desk2/protocol";
import { botView, isJob, jobView, specOf } from "./automationsModel";
import { totalMcpReads } from "./mcpModel";
import { Component } from "./dc/automations.logic";
import template from "./dc/automations.tpl.html?raw";

export function AutomationsView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const { projects } = useDesk();
  const native = isTauriRuntime();
  const { data: bots = [] } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList });
  const { data: templates = [], isError: templateError } = useQuery({ queryKey: ["automation-templates"], queryFn: api.automationsTemplates });
  const { data: devices = [] } = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, enabled: native });
  const { data: mcpLog = [] } = useQuery({ queryKey: ["mcp-action-log"], queryFn: () => api.mcpActionLog(100) });
  const { data: mcpStatus } = useQuery({ queryKey: ["mcp-status"], queryFn: () => api.mcpStatus() });
  const runQueries = useQueries({
    queries: bots.map((b) => ({ queryKey: ["automation-runs", b.id], queryFn: () => api.automationsRuns(b.id) })),
  });

  useEffect(() => {
    if (!native) return;
    const listeners = [
      listen<BotRun>(AUTOMATIONS_RUN_EVENT, ({ payload }) => {
        void qc.invalidateQueries({ queryKey: ["automation-runs", payload.botId] });
      }),
      listen("automations://changed", () => {
        void qc.invalidateQueries({ queryKey: ["automations"] });
      }),
      listen<RemoteDevice[]>("remote://status", ({ payload }) => qc.setQueryData(["remote-devices"], payload)),
      api.onMcpActionLog(() => {
        void qc.invalidateQueries({ queryKey: ["mcp-action-log"] });
        void qc.invalidateQueries({ queryKey: ["mcp-status"] });
      }),
    ];
    return () => listeners.forEach((listener) => void listener.then((off) => off()));
  }, [qc, native]);

  const now = Date.now();
  const running = new Set<string>();
  const jobs = [];
  const botTab = [];
  for (const [i, bot] of bots.entries()) {
    const runs = runQueries[i]?.data ?? [];
    if (runs.some((r) => r.status === "running")) running.add(bot.id);
    if (isJob(bot)) jobs.push(jobView(bot, runs, now, tr));
    else botTab.push(botView(bot, runs, now, tr));
  }

  const refresh = () => qc.invalidateQueries({ queryKey: ["automations"] });
  const actions = {
    setPaused: async (id: string, paused: boolean) => {
      await api.automationsPause(id, paused);
      await refresh();
    },
    runNow: api.automationsRunNow,
    memory: api.automationsMemory,
    saveMemory: api.automationsSaveMemory,
    copyWebhook: async (id: string) => {
      const { url, secret } = await api.automationsWebhook(id);
      await writeText(`curl -X POST -H "Authorization: Bearer ${secret}" "${url}"`);
      void refresh();
    },
    setPrompt: async (id: string, prompt: string) => {
      const bot = bots.find((b) => b.id === id);
      if (!bot) throw new Error(tr("Nie znaleziono bota."));
      await api.automationsUpdate(id, { ...specOf(bot), prompt });
      await refresh();
    },
    save: async (spec: BotSpec, id?: string) => {
      if (id) await api.automationsUpdate(id, spec);
      else await api.automationsCreate(spec);
      await refresh();
    },
  };
  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        jobs, bots: botTab, running, projects, actions, templates, templateError,
        paired: native && devices.length > 0, mcpLog, mcpReadTotal: totalMcpReads(mcpStatus),
        toast, tr,
      }}
      tr={tr}
    />
  );
}
