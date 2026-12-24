import { useMemo, useState } from "react";
import { ApiBotsPanel } from "./ApiBotsPanel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { accountDataApi, type ApiProvider } from "@/lib/accountDataApi";
import { SCREEN_ROUTE } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import type { AccountAgent } from "@desk2/protocol";
import { buildAccountRows } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
import template from "./dc/accounts.tpl.html?raw";

const AGENTS = ["claude", "codex", "gemini", "agy"];

/** Konta i limity (Konta.dc.html) on accounts_list / accounts_usage / account_*. */
export function AccountsView() {
  const qc = useQueryClient();
  const [apiTab, setApiTab] = useState(false);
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
  const rows = useMemo(() => buildAccountRows(accounts, usage), [accounts, usage]);

  const openShell = async (command: string) => {
    const home = (await api.bootstrap()).home;
    await desk.openProjectSession(home, "shell", { input: command });
    void navigate({ to: SCREEN_ROUTE.sesje });
  };
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: ["accounts"] }), qc.invalidateQueries({ queryKey: ["accounts-usage"] }), qc.invalidateQueries({ queryKey: ["account-usage-history"] })]);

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
    /** Creates the account, then runs the returned login command in a new terminal tile. */
    startLogin: async (agent: AccountAgent, name: string) => {
      const added = await api.accountAdd(agent, name);
      await reload();
      await openShell(added.loginCommand);
    },
  };

  return <div className="accounts-with-api">
    <nav className="accounts-api-tabs" aria-label="Rodzaj kont">
      <button aria-pressed={!apiTab} onClick={() => setApiTab(false)}>Konta CLI</button>
      <button aria-pressed={apiTab} onClick={() => setApiTab(true)}>Boty API i czaty</button>
    </nav>
    {apiTab ? <div className="accounts-api-content"><ApiBotsPanel /></div> : <DcView template={template} logic={Component} props={{ rows, history, historyError: !!historyError, autoSwitch: !!desk.layout?.autoSwitchAccounts, actions, toast, tr }} tr={tr} />}
  </div>;
}
