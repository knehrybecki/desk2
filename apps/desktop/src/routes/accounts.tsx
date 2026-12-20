import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import type { AccountAgent } from "@desk2/protocol";
import { buildAccountRows } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
import template from "./dc/accounts.tpl.html?raw";

/** Konta i limity (Konta.dc.html) on accounts_list / accounts_usage / account_*. */
export function AccountsView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const navigate = useNavigate();
  const desk = useDesk();

  const { data: accounts = [] } = useQuery({ queryKey: ["accounts"], queryFn: () => api.accountsList() });
  const { data: usage = [] } = useQuery({
    queryKey: ["accounts-usage"],
    queryFn: () => api.accountsUsage(["claude", "codex", "gemini"]),
    refetchInterval: 60_000,
  });
  const rows = useMemo(() => buildAccountRows(accounts, usage), [accounts, usage]);

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["accounts"] }), qc.invalidateQueries({ queryKey: ["accounts-usage"] })]);

  const actions = {
    setDefault: async (id: string) => {
      await api.accountSetDefault(id);
      await refresh();
    },
    remove: async (id: string) => {
      await api.accountRemove(id);
      await refresh();
    },
    reveal: (dir: string) => void api.revealPath(dir).catch(() => {}),
    /** Creates the account, then runs the returned login command in a new terminal tile. */
    startLogin: async (agent: AccountAgent, name: string) => {
      const added = await api.accountAdd(agent, name);
      await refresh();
      const home = (await api.bootstrap()).home;
      await desk.openProjectSession(home, "shell", { input: added.loginCommand });
      void navigate({ to: SCREEN_ROUTE.sesje });
    },
  };

  return <DcView template={template} logic={Component} props={{ rows, actions, toast, tr }} tr={tr} />;
}
