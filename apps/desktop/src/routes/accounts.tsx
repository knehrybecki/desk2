import { useMemo, useState } from "react";
import { ApiBotsPanel } from "./ApiBotsPanel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { accountDataApi, type ApiProvider } from "@/lib/accountDataApi";
import { SCREEN_ROUTE } from "@/lib/nav";
import { agentName } from "@/lib/projectView";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { InstallAgentDialog, type PendingAgentInstall } from "@/components/InstallAgentDialog";
import type { AccountAgent, AgentInfo } from "@desk2/protocol";
import { buildAccountRows, type AccountRow } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
import template from "./dc/accounts.tpl.html?raw";

const AGENTS = ["claude", "codex", "agy"];
const catalogIdOf = (agent: string) => (agent === "agy" ? "antigravity" : agent);

/** Konta i limity (Konta.dc.html) on accounts_list / accounts_usage / account_*. */
export function AccountsView() {
  const qc = useQueryClient();
  const [apiTab, setApiTab] = useState(false);
  const [pendingInstall, setPendingInstall] = useState<(PendingAgentInstall & {
    run: () => Promise<void>;
    cancel: () => void;
  }) | null>(null);
  const [installBusy, setInstallBusy] = useState(false);
  const toast = useToast();
  const tr = useTr();
  const navigate = useNavigate();
  const desk = useDesk();

  const { data: accounts = [] } = useQuery({ queryKey: ["accounts"], queryFn: () => api.accountsList() });
  const { data: usage = [] } = useQuery({
    queryKey: ["accounts-usage"],
    queryFn: () => api.accountsUsage(AGENTS),
    refetchInterval: 60_000,
  });
  const { data: history = [], error: historyError } = useQuery({
    queryKey: ["account-usage-history"], queryFn: accountDataApi.history, refetchInterval: 60_000,
  });
  const rows = useMemo(() => buildAccountRows(accounts, usage, desk.agents), [accounts, usage, desk.agents]);

  const openShell = async (command: string) => {
    const home = (await api.bootstrap()).home;
    await desk.openProjectSession(home, "shell", { view: "term", input: command });
    void navigate({ to: SCREEN_ROUTE.sesje });
  };
  const reload = () => Promise.all([
    qc.invalidateQueries({ queryKey: ["accounts"] }),
    qc.invalidateQueries({ queryKey: ["accounts-usage"] }),
    qc.invalidateQueries({ queryKey: ["account-usage-history"] }),
    qc.invalidateQueries({ queryKey: ["agents"] }),
  ]);

  const freshAgentInfo = async (agent: string): Promise<AgentInfo | undefined> => {
    const id = catalogIdOf(agent);
    if (isTauriRuntime()) {
      const list = await api.listAgents().catch(() => null);
      if (list) {
        qc.setQueryData(["agents"], list);
        return list.find((a) => a.id === id);
      }
    }
    return desk.agents.find((a) => a.id === id);
  };

  const askInstallThenRun = async (agent: string, onConfirmed: () => Promise<void>): Promise<boolean> => {
    const command = isTauriRuntime()
      ? await api.agentCliCommand(agent)
      : (desk.agents.find((a) => a.id === catalogIdOf(agent))?.installHint || "");
    if (!command) throw new Error(tr("Nie znaleziono programu tego agenta na komputerze."));
    return await new Promise<boolean>((resolve) => {
      setPendingInstall({
        agent,
        agentName: agentName(catalogIdOf(agent)),
        command,
        mode: "login",
        run: async () => {
          setInstallBusy(true);
          try {
            await onConfirmed();
            setPendingInstall(null);
            resolve(true);
          } catch (e) {
            setPendingInstall(null);
            toast(String(e));
            resolve(false);
          } finally {
            setInstallBusy(false);
          }
        },
        cancel: () => {
          setPendingInstall(null);
          resolve(false);
        },
      });
    });
  };

  const actions = {
    addApi: async (provider: ApiProvider, name: string, secret: string, model: string | null) => {
      await accountDataApi.addApi(provider, name, secret, model);
      await reload();
    },
    setDefault: async (id: string) => {
      await api.accountSetDefault(id);
      await reload();
    },
    remove: async (id: string) => {
      await api.accountRemove(id);
      await reload();
    },
    reveal: (dir: string) => void api.revealPath(dir).catch(() => {}),
    setAutoSwitch: async (enabled: boolean) => {
      await desk.updateLayout({ autoSwitchAccounts: enabled });
    },
    /** The button: every provider is asked again, not only the files read once more. */
    refresh: async () => {
      await api.accountsUsage(AGENTS, true);
      await reload();
    },
    login: openShell,
    loginAccount: async (row: AccountRow) => {
      const info = await freshAgentInfo(row.agent);
      const installed = info ? info.installed : row.cliInstalled !== false;
      if (!installed) {
        await askInstallThenRun(row.agent, async () => {
          const script = isTauriRuntime()
            ? await api.agentCliCommand(row.agent, { account: row.id, runLogin: true })
            : (row.loginCommand ?? "");
          await openShell(script);
          void qc.invalidateQueries({ queryKey: ["agents"] });
        });
        return;
      }
      const cmd = isTauriRuntime()
        ? await api.agentCliCommand(row.agent, { account: row.id, runLogin: true }).catch(() => row.loginCommand ?? "")
        : (row.loginCommand ?? "");
      if (cmd) await openShell(cmd);
    },
    /** Creates the account, then runs the returned login command in a new terminal tile. */
    startLogin: async (agent: AccountAgent, name: string): Promise<boolean> => {
      const info = await freshAgentInfo(agent);
      if (info && !info.installed) {
        return await askInstallThenRun(agent, async () => {
          const added = await api.accountAdd(agent, name);
          await reload();
          const script = isTauriRuntime()
            ? await api.agentCliCommand(agent, { account: added.account.id, runLogin: true })
            : added.loginCommand;
          await openShell(script);
        });
      }
      const added = await api.accountAdd(agent, name);
      await reload();
      await openShell(added.loginCommand);
      return true;
    },
  };

  return <div className="accounts-with-api">
    <nav className="tabs acct-tabs" aria-label={tr("Rodzaj kont")}>
      <button type="button" aria-pressed={!apiTab} onClick={() => setApiTab(false)}>{tr("Konta CLI")}</button>
      <button type="button" aria-pressed={apiTab} onClick={() => setApiTab(true)}>{tr("Boty API i czaty")}</button>
    </nav>
    {apiTab ? <div className="accounts-api-content"><ApiBotsPanel /></div> : <DcView template={template} logic={Component} props={{ rows, history, historyError: !!historyError, autoSwitch: !!desk.layout?.autoSwitchAccounts, actions, toast, tr }} tr={tr} />}
    {pendingInstall && (
      <InstallAgentDialog
        pending={pendingInstall}
        busy={installBusy}
        onConfirm={() => void pendingInstall.run()}
        onCancel={pendingInstall.cancel}
      />
    )}
  </div>;
}
