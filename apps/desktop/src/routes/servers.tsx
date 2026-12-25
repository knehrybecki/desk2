import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { remoteNative } from "./remoteNativeApi";
import { api, isTauriRuntime } from "@/lib/api";
import { serverActivity, mergeServerActivity, type ServerActivity } from "@/lib/serverActivity";
import { CHAT_MODELS } from "@/lib/chatCatalog";
import { showLoose } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useChatsCore } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { ServerHost, ServerInventory } from "@desk2/protocol";
import { buildDiscoveryThreadOptions, formatSshCommand, isSafeSshAlias, mergeSshScan, safeAliasesForCheck } from "./serversModel";
import { Component } from "./dc/servers.logic";
import template from "./dc/servers.tpl.html?raw";

const SERVERS_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("srv.") || k.startsWith("common.")) SERVERS_KEY_OF.set(v, k);
}

/** Serwery i połączenia (Serwery.dc.html) backed by servers.rs Tauri wrappers (servers_load / servers_scan_ssh / servers_save). */
export function ServersView() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { store } = useChatsCore();
  const desk = useDesk();
  const { lang } = usePrefs();

  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl") return text;
      const key = SERVERS_KEY_OF.get(text);
      return key ? translate(lang, key) : text;
    },
    [lang],
  );

  const inventoryQuery = useQuery({
    queryKey: ["servers-inventory"],
    queryFn: () => api.serversLoad(),
  });

  const activityQuery = useQuery({ queryKey: ["server-activity"], queryFn: serverActivity.list, refetchInterval: 30_000 });
  useEffect(() => {
    const listener = serverActivity.listen(event => {
      qc.setQueryData<ServerActivity[]>(["server-activity"], current => mergeServerActivity(current ?? [], [event]));
    });
    return () => { void listener.then(off => off()).catch(() => {}); };
  }, [qc]);

  const inventory: ServerInventory = inventoryQuery.data ?? { hosts: [], knownHostsCount: 0, changes: {} };

  const autoCheckedRef = useRef(false);
  useEffect(() => {
    if (autoCheckedRef.current || !inventoryQuery.isSuccess || inventoryQuery.isFetching) return;
    autoCheckedRef.current = true;
    const aliases = safeAliasesForCheck(inventoryQuery.data?.hosts ?? []);
    if (aliases.length === 0) return;
    const run = async () => {
      for (const alias of aliases) {
        try {
          const next = await api.serversMapResult(alias);
          if (next) {
            await qc.cancelQueries({ queryKey: ["servers-inventory"] });
            qc.setQueryData(["servers-inventory"], next);
            toast(tr("Wczytano wynik mapowania dla {alias}.").replace("{alias}", alias));
          }
        } catch (e) {
          toast(tr("Błąd: {e}").replace("{e}", String(e)));
        }
      }
    };
    void run();
  }, [inventoryQuery.isSuccess, inventoryQuery.isFetching, inventoryQuery.data, qc, toast, tr]);

  const actions = useMemo(
    () => ({
      saveInventory: async (next: ServerInventory) => {
        await api.serversSave(next);
        qc.setQueryData(["servers-inventory"], next);
      },
      syncSsh: async () => {
        const scanned = await api.serversScanSsh();
        const current = qc.getQueryData<ServerInventory>(["servers-inventory"]) ?? inventory;
        const merged = mergeSshScan(current, scanned);
        await api.serversSave(merged.inventory);
        qc.setQueryData(["servers-inventory"], merged.inventory);
        return { added: merged.added, updated: merged.updated };
      },
      mapWithClaude: async (host: ServerHost) => {
        if (!isSafeSshAlias(host.alias)) {
          toast(tr("Alias hosta zawiera niedozwolone znaki."));
          return;
        }
        try {
          const prompt = await api.serversMapPrompt(host.alias);
          const opts = buildDiscoveryThreadOptions(
            host.alias,
            prompt,
            CHAT_MODELS,
            tr("Mapowanie: {alias}").replace("{alias}", host.alias),
          );
          const threadId = store.create(opts);
          void store.send(threadId, prompt.prompt);
          showLoose(threadId);
          void navigate({ to: SCREEN_ROUTE.rozmowa });
        } catch (e) {
          toast(tr("Błąd: {e}").replace("{e}", String(e)));
        }
      },
      loadMapResult: async (alias: string): Promise<ServerInventory | null> => {
        if (!isSafeSshAlias(alias)) {
          toast(tr("Alias hosta zawiera niedozwolone znaki."));
          return null;
        }
        const next = await api.serversMapResult(alias);
        if (!next) {
          toast(tr("Brak wyniku mapowania dla {alias}.").replace("{alias}", alias));
          return null;
        }
        await qc.cancelQueries({ queryKey: ["servers-inventory"] });
        qc.setQueryData(["servers-inventory"], next);
        toast(tr("Wczytano wynik mapowania dla {alias}.").replace("{alias}", alias));
        return next;
      },
      openSshTerminal: async (host: ServerHost) => {
        const cmd = isTauriRuntime() ? await remoteNative.sshCommand(host.alias) : formatSshCommand(host);
        if (cmd === null) {
          toast(tr("Alias hosta zawiera niedozwolone znaki."));
          return;
        }
        try {
          const home = (await api.bootstrap()).home;
          await desk.openProjectSession(home, "shell", { input: cmd });
          void navigate({ to: SCREEN_ROUTE.sesje });
        } catch (e) {
          toast(tr("Błąd: {e}").replace("{e}", String(e)));
        }
      },
      openSessionsScreen: (hostAlias: string) => {
        toast(tr("Otwieram sesje ({host}).").replace("{host}", hostAlias));
        void navigate({ to: SCREEN_ROUTE.sesje });
      },
    }),
    [desk, inventory, navigate, qc, store, toast, tr],
  );

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        inventory,
        activity: activityQuery.data ?? [],
        activityError: activityQuery.isError,
        isLoading: inventoryQuery.isLoading,
        actions,
        toast,
        tr,
      }}
      tr={tr}
    />
  );
}
