import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { usePrefs } from "@/state/prefs";
import { AskFirst } from "@/components/AskFirst";
import { Dialog, Input, useToast } from "@desk2/ui";
import type { RemoteDevice } from "@desk2/protocol";
import { Component } from "./dc/remote.logic";
import template from "./dc/remote.tpl.html?raw";
import { PeerSection } from "@/peer/PeerParts";
import { fixtureState } from "@/peer/peerFixture";
import { NativeRemoteView } from "./remoteNative";
import { deviceViews } from "./remoteModel";

/** Zdalnie i telefon (Zdalnie.dc.html) on remote_* / cloudflared_* and the `remote://status` event. */
export function RemoteView() {
  if (isTauriRuntime()) return <NativeRemoteView />;
  // The preview has the section of the computers too, for the pictures of it.
  return fixtureState() ? <div className="scr stage-bg" style={{ overflow: "auto", padding: 24 }}><PeerSection /></div> : <PreviewRemoteView />;
}

function PreviewRemoteView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const { lang } = usePrefs();
  const navigate = useNavigate();
  /** The address being written; null: nobody asks for it. */
  const [relay, setRelay] = useState<string | null>(null);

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
    const listening = listen<RemoteDevice[]>("remote://status", (ev) => qc.setQueryData(["remote-devices"], ev.payload));
    return () => void listening.then((off) => off());
  }, [qc]);

  const views = useMemo(() => deviceViews(devices), [devices]);

  const actions = {
    newPairing: () => void qc.invalidateQueries({ queryKey: ["remote-pairing"] }),
    revoke: async (nodeId: string) => {
      await api.remoteRevoke(nodeId);
      await qc.invalidateQueries({ queryKey: ["remote-devices"] });
    },
    /** An own relay needs its address first; without one nothing changes. */
    toggleRelay: () => (settings?.relayUrl ? saveRelay(null) : setRelay("https://")),
  };
  const saveRelay = (relayUrl: string | null) =>
    void api
      .setRemoteSettings({ ...(settings ?? { cloudflareTunnel: null }), relayUrl })
      .then(() => Promise.all([qc.invalidateQueries({ queryKey: ["remote-settings"] }), qc.invalidateQueries({ queryKey: ["remote-info"] })]))
      .then(() => toast(tr(relayUrl ? "Przekaźnik: własny" : "Przekaźnik: publiczny, darmowy")))
      .catch((e) => toast(String(e)));
  const go = useCallback((s: Screen) => void navigate({ to: SCREEN_ROUTE[s] }), [navigate]);

  return (
    <>
      <DcView
        template={template}
        logic={Component}
        props={{ devices: views, info, settings, tunnel, pairing, actions, go, toast, tr, lang }}
        tr={tr}
      />
      {relay !== null && (
        <Dialog label={tr("Adres własnego przekaźnika iroh")} small onClose={() => setRelay(null)}>
          <AskFirst
            label={tr("Adres własnego przekaźnika iroh")}
            question={tr("Adres własnego przekaźnika iroh")}
            yes={tr("Zapisz")}
            busy={!/^https:\/\/\S/.test(relay.trim())}
            onNo={() => setRelay(null)}
            onYes={() => {
              setRelay(null);
              saveRelay(relay.trim());
            }}
          >
            <Input aria-label={tr("Adres własnego przekaźnika iroh")} value={relay} onChange={(e) => setRelay(e.target.value)} />
          </AskFirst>
        </Dialog>
      )}
    </>
  );
}
