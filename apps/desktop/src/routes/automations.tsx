import { useEffect } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open } from "@tauri-apps/plugin-dialog";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { apiBotsSnapshot, profileAgents } from "./apiBotsApi";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { AUTOMATIONS_RUN_EVENT, type BotRun, type BotSpec, type RemoteDevice } from "@desk2/protocol";
import { botView, isJob, isPersonalBot, jobView, specOf } from "./automationsModel";
import { totalMcpReads } from "./mcpModel";
import { Component } from "./dc/automations.logic";
import { AutomationChannelsPanel } from "./automationChannels";
import template from "./dc/automations.tpl.html?raw";

export function AutomationsView({ page = "jobs" }: { page?: "jobs" | "bots" }) {
  const qc = useQueryClient();
  const { data: apiProfiles } = useQuery({ queryKey: ["api-bots"], queryFn: apiBotsSnapshot });
  const toast = useToast();
  const tr = useTr();
  const { projects } = useDesk();
  const native = isTauriRuntime();
  const { data: bots = [], isPending: loading, error: loadError } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList });
  const { data: templates = [], isError: templateError } = useQuery({ queryKey: ["automation-templates"], queryFn: api.automationsTemplates });
  const { data: devices = [] } = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, enabled: native });
  const { data: mcpLog = [] } = useQuery({ queryKey: ["mcp-action-log"], queryFn: () => api.mcpActionLog(100) });
  const { data: mcpStatus } = useQuery({ queryKey: ["mcp-status"], queryFn: () => api.mcpStatus() });
  const runQueries = useQueries({
    queries: bots.map((b) => ({ queryKey: ["automation-runs", b.id], queryFn: () => api.automationsRuns(b.id), refetchInterval: 5000 })),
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
      listen<string>("automations://error", ({ payload }) => toast(String(payload))),
      listen<RemoteDevice[]>("remote://status", ({ payload }) => qc.setQueryData(["remote-devices"], payload)),
      api.onMcpActionLog(() => {
        void qc.invalidateQueries({ queryKey: ["mcp-action-log"] });
        void qc.invalidateQueries({ queryKey: ["mcp-status"] });
      }),
    ];
    return () => listeners.forEach((listener) => void listener.then((off) => off()));
  }, [qc, native, toast]);

  const { data: channels } = useQuery({ queryKey: ["automation-channels"], queryFn: api.automationsChannels });
  const now = Date.now();
  const running = new Set<string>();
  const runErrors: Record<string, string> = {};
  const jobs = [];
  const botTab = [];
  for (const [i, bot] of bots.entries()) {
    const runs = runQueries[i]?.data ?? [];
    if (runQueries[i]?.error) runErrors[bot.id] = String(runQueries[i].error);
    if (runs.some((r) => r.status === "running")) running.add(bot.id);
    // Keep personal chat bots strictly in Boty — never duplicate them into Automatyzacje.
    if (!isPersonalBot(bot)) {
      if (isJob(bot) || page === "jobs") jobs.push(jobView(bot, runs, now, tr));
    }
    botTab.push(botView(bot, runs, now, tr));
  }

  const refresh = () => qc.invalidateQueries({ queryKey: ["automations"] });
  const actions = {
    retry: () => {
      void refresh();
      void qc.invalidateQueries({ queryKey: ["automation-runs"] });
    },
    chooseProject: async () => {
      if (!native) throw new Error(tr("Wybór folderu jest dostępny w aplikacji komputerowej."));
      const selected = await open({ directory: true, multiple: false, title: tr("Wybierz folder projektu") });
      return typeof selected === "string" ? selected : null;
    },
    remove: async (id: string) => {
      await api.automationsDelete(id);
      qc.removeQueries({ queryKey: ["automation-runs", id] });
      await refresh();
    },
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
    <div className="automation-page">
    <AutomationChannelsPanel />
    <DcView
      template={template}
      logic={Component}
      props={{
        apiAgents: profileAgents(apiProfiles),
        page, loading, loadError: loadError ? String(loadError) : "", jobs, bots: botTab, running, runErrors, projects, actions, templates, templateError,
        paired: native && devices.length > 0, mcpLog, mcpReadTotal: totalMcpReads(mcpStatus),
        toast, tr, smtpReady: channels?.smtpReady, grokReady: channels?.grokReady, hosts: channels?.hosts,
      }}
      tr={tr}
    />
    </div>
  );
}
