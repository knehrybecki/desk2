import { useCallback, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import type { RemoteDevice } from "@desk2/protocol";
import { Component } from "./dc/remote.logic";
import template from "./dc/remote.tpl.html?raw";
import { NativeRemoteView } from "./remoteNative";
import { deviceViews } from "./remoteModel";

/** Zdalnie i telefon (Zdalnie.dc.html) on remote_* / cloudflared_* and the `remote://status` event. */
export function RemoteView() {
  if (isTauriRuntime()) return <NativeRemoteView />;
  return <PreviewRemoteView />;
}

function PreviewRemoteView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const { lang } = usePrefs();
  const navigate = useNavigate();

  // The remote endpoint is idempotent to start; it gives the pairing code something to point at.
  const { data: info } = useQuery({ queryKey: ["remote-info"], queryFn: () => (isTauriRuntime() ? api.remoteStart() : api.remoteStatus()) });
  const { data: devices = [] } = useQuery({ queryKey: ["remote-devices"], queryFn: () => api.remoteDevices(), enabled: Boolean(info) });
  const { data: settings } = useQuery({ queryKey: ["remote-settings"], queryFn: () => api.remoteSettings() });
  const { data: tunnel } = useQuery({ queryKey: ["cloudflared"], queryFn: () => api.cloudflaredStatus(), refetchInterval: 5000 });
  const { data: pairing } = useQuery({
    queryKey: ["remote-pairing"],
    queryFn: () => api.remotePairing(),
    enabled: Boolean(info),
    staleTime: Infinity,
  });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let off: (() => void) | undefined;
    void listen<RemoteDevice[]>("remote://status", (ev) => qc.setQueryData(["remote-devices"], ev.payload)).then((f) => (off = f));
    return () => off?.();
  }, [qc]);

  const views = useMemo(() => deviceViews(devices), [devices]);

  const actions = {
    newPairing: () => void qc.invalidateQueries({ queryKey: ["remote-pairing"] }),
    revoke: async (nodeId: string) => {
      await api.remoteRevoke(nodeId);
      await qc.invalidateQueries({ queryKey: ["remote-devices"] });
    },
    /** Cloudflare route runs the user's tunnel; the other routes stop it. */
    pickRoute: (id: string) => {
      const run = id === "cloudflare" ? api.cloudflaredStart() : api.cloudflaredStop();
      void run.then((st) => qc.setQueryData(["cloudflared"], st)).catch((e) => toast(String(e)));
    },
    toggleRelay: () => {
      const cur = settings ?? { relayUrl: null, cloudflareTunnel: null };
      const relayUrl = cur.relayUrl ? null : window.prompt(tr("Adres własnego przekaźnika iroh"), "https://") || null;
      void api
        .setRemoteSettings({ ...cur, relayUrl })
        .then(() => Promise.all([qc.invalidateQueries({ queryKey: ["remote-settings"] }), qc.invalidateQueries({ queryKey: ["remote-info"] })]))
        .catch((e) => toast(String(e)));
    },
  };
  const go = useCallback((s: Screen) => void navigate({ to: SCREEN_ROUTE[s] }), [navigate]);

  return (
    <DcView
      template={template}
      logic={Component}
      props={{ devices: views, info, settings, tunnel, pairing, actions, go, toast, tr, lang }}
      tr={tr}
    />
  );
}
