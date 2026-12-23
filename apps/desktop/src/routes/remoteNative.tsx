import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { RefreshCw, Smartphone, Terminal } from "lucide-react";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { PhoneApps } from "@/components/PhoneApps";
import { qrFor } from "./remoteModel";
import { AskFirst } from "@/components/AskFirst";
import { AppleAdvanced, AppleMain, useAppleKey } from "./remoteApple";
import { ServeHosts } from "./remoteServe";
import { deliveryLabel, minuteInput, minuteValue, phoneNoticeHelp, remoteNative, rightsOf, type PushEvent } from "./remoteNativeApi";

/** The other kinds have their switches in Opcje, beside those of Desk and of this computer. */
const EVENTS: [PushEvent, string][] = [["call", "Agent dzwoni"]];
const RIGHTS = [
  ["sessions", "Sesje, czat i terminal"],
  ["approvals", "Odpowiadanie na zgody"],
  ["screen", "Ekran, mysz i klawiatura"],
  ["power", "Budzenie, blokada i uśpienie"],
  ["files", "Pliki i schowek"],
  ["unlock", "Odblokowanie komputera hasłem"],
] as const;
const MAIL_CHANNEL = "mail";

function formatCountdown(expiresAt: number, nowSec: number): { text: string; expired: boolean } {
  const left = Math.max(0, Math.floor(expiresAt - nowSec));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return {
    text: `${m}:${String(s).padStart(2, "0")}`,
    expired: left <= 0,
  };
}

export function NativeRemoteView() {
  const tr = useTr();
  const desk = useDesk();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [server, setServer] = useState("");
  const [token, setToken] = useState("");
  const [pushConsent, setPushConsent] = useState(false);
  const [relay, setRelay] = useState<string | null>(null);
  const [tunnelName, setTunnelName] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [port, setPort] = useState("22");
  const [identity, setIdentity] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [channelToken, setChannelToken] = useState("");
  const [channelConsent, setChannelConsent] = useState(false);
  const [tailscaleText, setTailscaleText] = useState("Nie sprawdzono");
  const [hostStatus, setHostStatus] = useState<Record<string, string>>({});
  const [routeChoice, setRouteChoice] = useState<"relay" | "tailscale" | "cloudflare">("relay");
  /** What the page asks about before it goes: `phone:<id>` or `host:<alias>`. */
  const [asking, setAsking] = useState("");
  const [pairing, setPairing] = useState<{ payload: string; expiresAt: number } | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const info = useQuery({ queryKey: ["remote-info"], queryFn: api.remoteStatus, refetchInterval: 5000 });
  const devices = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, refetchInterval: 5000 });
  const settings = useQuery({ queryKey: ["remote-settings"], queryFn: api.remoteSettings });
  const push = useQuery({ queryKey: ["remote-push"], queryFn: remoteNative.push, refetchInterval: 5000 });
  const appleKey = useAppleKey();
  const servers = useQuery({ queryKey: ["servers-inventory"], queryFn: api.serversLoad });
  const tunnel = useQuery({ queryKey: ["cloudflared"], queryFn: api.cloudflaredStatus, refetchInterval: 5000 });

  // Live 1s countdown for the active QR pairing code
  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);

  // Automatically fetch a fresh pairing QR code on first open so it looks ready like the mockup
  useEffect(() => {
    let alive = true;
    if (pairing || desk.locked) return;
    void api
      .remotePairing()
      .then((res) => {
        if (alive) {
          setPairing(res);
          setNowSec(Math.floor(Date.now() / 1000));
          void qc.invalidateQueries({ queryKey: ["remote-info"] });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [desk.locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const qr = pairing ? qrFor(pairing.payload) : null;
  const cd = pairing ? formatCountdown(pairing.expiresAt, nowSec) : null;
  const refresh = () =>
    Promise.all(
      ["remote-info", "remote-devices", "remote-settings", "remote-push", "servers-inventory", "cloudflared"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const savePreference = (patch: Partial<NonNullable<typeof push.data>["preferences"]>) =>
    run(async () => {
      if (!push.data) return;
      await remoteNative.savePush({
        server: push.data.server,
        token: null,
        preferences: { ...push.data.preferences, ...patch },
      });
    });

  const loadError = info.error || devices.error || settings.error || push.error || servers.error || tunnel.error;
  const applePhones = push.data?.apple ?? [];
  const androidOn = Object.entries(push.data?.direct ?? {}).some(([id, allowed]) => allowed && push.data?.devices[id]);
  const pushBadge = androidOn && !applePhones.length ? "Gotowe" : applePhones.length
    ? appleKey.data?.configured || appleKey.data?.server ? "Gotowe" : "Brak klucza Apple"
    : push.data?.server ? "ntfy" : "Nie ustawiono";
  const running = Boolean(info.data?.running);
  const deviceList = devices.data ?? [];
  const onlineCount = deviceList.filter((d) => Boolean(d.route)).length;
  const iosDevice = deviceList.find((d) => /iphone|ipad|ios/i.test(d.name)) ?? deviceList[0] ?? null;
  const androidDevice = deviceList.find((d) => /android|pixel|samsung|galaxy/i.test(d.name)) ?? deviceList[1] ?? null;
  const activeSessionsCount = desk.sessions.length;

  return (
    <div className="scr stage-bg desk-remote">
      <div className="page">
        <header className="page-head" style={{ alignItems: "center" }}>
          <h1 className="hero-title">{tr("Zdalnie i telefon")}</h1>
          <div className="row" style={{ gap: 8 }}>
            <span className={running ? "dot dot--emerald live-dot" : "dot"} aria-hidden="true" />
            <span className="mono">
              {onlineCount} online
            </span>
            <span className="subtle">·</span>
            <span className="muted">
              {tr("Sparowane urządzenia")} <span className="mono">{deviceList.length}</span>
            </span>
          </div>
        </header>

        {(error || loadError) && (
          <div role="alert" className="surface card t-rose" style={{ padding: "12px 16px" }}>
            {error || String(loadError)}
          </div>
        )}
        {notice && (
          <p role="status" className="surface card t-emerald" style={{ padding: "12px 16px" }}>
            {notice}
          </p>
        )}

        <fieldset disabled={busy || desk.locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} className="stack">
          {/* Mockup hero 2-column grid: QR + Paired Devices on left, iOS/Android Phone Studio on right */}
          <div className="remote-grid">
            <div className="stack" style={{ gap: 16, minWidth: 0 }}>
              <section className="remote-pair card surface cyan-glow live-border">
                <div className="qr pop-in" data-theme="light">
                  {qr && cd && !cd.expired ? (
                    <svg
                      viewBox={qr.view}
                      width="145"
                      height="145"
                      shapeRendering="crispEdges"
                      role="img"
                      aria-label={tr("Kod QR do parowania telefonu")}
                    >
                      <rect width="100%" height="100%" fill="white" />
                      <path d={qr.path} fill="black" />
                    </svg>
                  ) : (
                    <span className="ui-strong" style={{ fontSize: 12, padding: 12, textAlign: "center" }}>
                      {cd?.expired ? tr("Kod wygasł") : tr("Kliknij Nowy kod")}
                    </span>
                  )}
                </div>

                <div className="stack" style={{ gap: 10 }}>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <h2 className="subheading">{tr("Zeskanuj, aby sparować")}</h2>
                    <span className="mono muted caption">· E2E X25519</span>
                  </div>

                  <div className="row wrap" style={{ gap: 10 }}>
                    {cd && !cd.expired && (
                      <span className="row muted" style={{ gap: 6, fontSize: 12 }}>
                        {tr("Wygasa za")} <span className="mono t-accent" style={{ fontSize: 14, letterSpacing: "-0.03em" }}>{cd.text}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        void run(async () => {
                          // The click also ends "Wyłącz"; a code asked for by the page itself does not.
                          await api.remoteStart();
                          const next = await api.remotePairing();
                          setPairing(next);
                          setNowSec(Math.floor(Date.now() / 1000));
                        })
                      }
                    >
                      <RefreshCw size={12} aria-hidden="true" /> {tr("Nowy kod")}
                    </button>
                    {running && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm remote-disconnect"
                        onClick={() =>
                          void run(async () => {
                            await api.remoteStop();
                            setPairing(null);
                          })
                        }
                      >
                        {tr("Wyłącz")}
                      </button>
                    )}
                  </div>

                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="badge badge--emerald">
                      <span className={running ? "dot dot--emerald live-dot" : "dot"} aria-hidden="true" />
                      {tr("Bezpośrednio w LAN")}
                    </span>
                    <span className="badge badge--accent">
                      <span className="dot dot--accent" aria-hidden="true" />
                      Desk Relay E2E
                    </span>
                  </div>

                  <p className="muted caption">
                    {tr("Bez haseł i konta w chmurze: klucze zostają w pęku kluczy iOS i w Android Keystore.")}
                  </p>
                  <PhoneApps />
                </div>
              </section>

              <section className="surface remote-devices">
                <div className="between">
                  <h2 className="subheading">{tr("Sparowane urządzenia")}</h2>
                  {deviceList.length > 0 && <span className="badge mono">{deviceList.length}</span>}
                </div>
                <div className="list stagger">
                  {deviceList.map((d) => (
                    <div className="remote-unit" key={d.nodeId}>
                      <div className="row" style={{ gap: 12 }}>
                        <span className="remote-icon">
                          <Smartphone size={18} aria-hidden="true" />
                        </span>
                        <div className="grow row wrap" style={{ gap: 8 }}>
                          <strong className="ui-strong">{d.name}</strong>
                          <span className="row caption muted" style={{ gap: 4}}>
                            <span className={d.route ? "dot dot--emerald live-dot" : "dot"} aria-hidden="true" />
                            {d.route ? d.route.kind : tr("offline")} · {d.nodeId.slice(0, 8)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn-ghost btn-sm remote-disconnect"
                          onClick={() => setAsking(`phone:${d.nodeId}`)}
                        >
                          {tr("Odłącz")}
                        </button>
                      </div>
                      {asking === `phone:${d.nodeId}` && (
                        <AskFirst
                          label={`${tr("Odłącz")} · ${d.name}`}
                          question={tr("Odłączyć urządzenie? Straci dostęp i przyszłe powiadomienia.")}
                          yes={tr("Tak, odłącz")}
                          busy={busy}
                          onNo={() => setAsking("")}
                          onYes={() => {
                            setAsking("");
                            void run(() => api.remoteRevoke(d.nodeId));
                          }}
                        />
                      )}

                      <div className="row remote-perms wrap">
                        {(push.data?.server || applePhones.includes(d.nodeId) || push.data?.direct?.[d.nodeId] !== undefined) && (
                          <label className="row" style={{ gap: 8 }}>
                            <button
                              type="button"
                              className="switch"
                              role="switch"
                              aria-checked={!!push.data?.devices[d.nodeId]}
                              aria-label={`${d.name} · ${tr("Powiadomienia")}`}
                              onClick={() => void run(() => remoteNative.device(d.nodeId, !push.data?.devices[d.nodeId]))}
                            />
                            <span>{tr("Powiadomienia")}</span>
                          </label>
                        )}
                        {phoneNoticeHelp(d, push.data) && <span className="muted">{tr(phoneNoticeHelp(d, push.data)!)}</span>}
                        {RIGHTS.map(([right, label]) => {
                          const rights = rightsOf(d);
                          return (
                            <label key={right} className="row" style={{ gap: 8 }}>
                              <button
                                type="button"
                                className="switch"
                                role="switch"
                                aria-checked={!!rights[right]}
                                aria-label={`${d.name} · ${tr(label)}`}
                                onClick={() => void run(() => remoteNative.rights(d.nodeId, { ...rights, [right]: !rights[right] }))}
                              />
                              <span>{tr(label)}</span>
                            </label>
                          );
                        })}
                        {rightsOf(d).unlock && (
                          <span className="muted">{tr("Hasło wpisujesz na telefonie za każdym razem. Desk go nie zapisuje i wpisuje je tylko na ekranie blokady Maca.")}</span>
                        )}
                        {rightsOf(d).screen && (
                          <span className="muted">{tr("Kto steruje myszą i klawiaturą, może na tym komputerze wszystko, także zmienić te przełączniki.")}</span>
                        )}
                      </div>
                    </div>
                  ))}
                  {!deviceList.length && (
                    <div className="remote-idle muted">{tr("Zeskanuj kod telefonem, aby dodać urządzenie.")}</div>
                  )}
                </div>
              </section>
            </div>

            {/* Right phone studio preview matching the mockup — strictly real live data */}
            <section className="surface dot-grid remote-studio" aria-label={tr("Podgląd telefonów")}>
              <div className="remote-phones stagger">
                <div className="remote-phone">
                  <div className="device device--ios" data-theme="obsidian">
                    <div className="status">
                      <span className="mono">{new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                      <span className="mono muted" style={{ fontSize: 10 }}>P2P</span>
                    </div>
                    <div className="appbar">
                      <span className="row" style={{ gap: 6 }}>
                        <Terminal size={15} className="t-accent" aria-hidden="true" />
                        <strong className="section">Desk</strong>
                      </span>
                      <span className={iosDevice?.route ? "badge badge--emerald" : "badge"}>
                        {iosDevice?.route ? iosDevice.route.kind : tr("gotowy")}
                      </span>
                    </div>
                    <div className="remote-mobile">
                      {iosDevice ? (
                        <div className="surface remote-box">
                          <strong className="ui-strong">{iosDevice.name}</strong>
                          <span className="caption muted">
                            {iosDevice.route ? `${tr("Połączono")}: ${iosDevice.route.kind}` : tr("Sparowany · offline")}
                          </span>
                          <span className="mono caption">
                            {tr("Aktywne sesje")}: {activeSessionsCount}
                          </span>
                        </div>
                      ) : (
                        <div className="remote-idle">
                          <Smartphone size={22} className="muted" aria-hidden="true" />
                          <strong className="section">{tr("Desk na iOS")}</strong>
                          <span className="caption muted">
                            {tr("Zeskanuj kod QR po lewej, aby zatwierdzać zgody i rozmawiać z agentami na iPhonie.")}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="remote-edge"><i /></div>
                  </div>
                  <span className="row ui-strong">
                    iPhone <span className="muted caption">· iOS</span>
                  </span>
                </div>

                <div className="remote-phone">
                  <div className="device device--android" data-theme="obsidian">
                    <div className="status">
                      <span className="mono">{new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                      <span className="mono muted" style={{ fontSize: 10 }}>E2E</span>
                    </div>
                    <div className="appbar">
                      <div className="row" style={{ gap: 6 }}>
                        <span className={running ? "dot dot--accent live-dot" : "dot"} aria-hidden="true" />
                        <strong className="section">Terminal</strong>
                      </div>
                      <span className="badge badge--accent">iroh</span>
                    </div>
                    <div className="remote-mobile">
                      {androidDevice ? (
                        <div className="surface remote-box">
                          <strong className="ui-strong">{androidDevice.name}</strong>
                          <span className="caption muted">
                            {androidDevice.terminalAccess ? tr("Terminal włączony") : tr("Terminal wyłączony")}
                          </span>
                        </div>
                      ) : (
                        <div className="remote-idle">
                          <Terminal size={22} className="muted" aria-hidden="true" />
                          <strong className="section">{tr("Desk na Androida")}</strong>
                          <span className="caption muted">
                            {tr("Bezpieczny dostęp do terminala i powiadomień przez szyfrowane P2P.")}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="remote-edge"><i /></div>
                  </div>
                  <span className="row ui-strong">
                    Android <span className="muted caption">· E2E</span>
                  </span>
                </div>
              </div>

              <div className="remote-state glass between" role="status">
                <div className="row wrap" style={{ gap: 8 }}>
                  <span className={running ? "dot dot--emerald live-dot" : "dot"} aria-hidden="true" />
                  <span className="ui-strong">{running ? tr("P2P działa") : tr("P2P wyłączone")}</span>
                  <span className="subtle">·</span>
                  <span className="muted caption">
                    {tr("Sesje")}: <span className="mono">{activeSessionsCount}</span>
                  </span>
                </div>
                <span className="badge mono">{tunnel.data?.state || "iroh"}</span>
              </div>
            </section>
          </div>

          {/* Lower 2-column grid matching mockup: Połączenie spoza domu + Powiadomienia na telefon */}
          <div className="remote-net">
            <section className="surface card stack" style={{ gap: 12 }}>
              <div className="between wrap">
                <h2 className="subheading">{tr("Połączenie spoza domu")}</h2>
                <span className="row" style={{ gap: 6 }}>
                  <span className={running ? "dot dot--emerald" : "dot"} aria-hidden="true" />
                  <span className="muted caption">{tunnel.data?.state || "Desk Relay E2E"}</span>
                </span>
              </div>
              <p className="muted caption">
                {tr("W tej samej sieci telefon łączy się bezpośrednio. Poza domem Desk używa szyfrowanego iroh P2P lub wybranego tunelu.")}
              </p>

              <button
                type="button"
                className="net-opt"
                aria-pressed={routeChoice === "relay"}
                onClick={() => setRouteChoice("relay")}
              >
                <span className="radio" />
                <span className="grow stack" style={{ gap: 2}}>
                  <span className="row" style={{ gap: 8 }}>
                    <span className="ui-strong">Desk Relay E2E</span>
                    <span className="badge">{tr("Zalecane")}</span>
                  </span>
                  <span className="muted caption">
                    {tr("Działa od razu bez konfiguracji routera. Cały ruch jest szyfrowany end-to-end (iroh).")}
                  </span>
                  {settings.data?.relayUrl && <span className="mono subtle caption">{settings.data.relayUrl}</span>}
                </span>
              </button>

              <button
                type="button"
                className="net-opt"
                aria-pressed={routeChoice === "tailscale"}
                onClick={() => setRouteChoice("tailscale")}
              >
                <span className="radio" />
                <span className="grow stack" style={{ gap: 2}}>
                  <span className="row between" style={{ width: "100%" }}>
                    <span className="ui-strong">Tailscale</span>
                    <span className="mono caption muted">{tailscaleText}</span>
                  </span>
                  <span className="muted caption">{tr("Bezpośrednia sieć prywatna WireGuard między Twoimi urządzeniami.")}</span>
                </span>
              </button>

              <button
                type="button"
                className="net-opt"
                aria-pressed={routeChoice === "cloudflare"}
                onClick={() => setRouteChoice("cloudflare")}
              >
                <span className="radio" />
                <span className="grow stack" style={{ gap: 2}}>
                  <span className="row between" style={{ width: "100%" }}>
                    <span className="ui-strong">{tr("Tunel Cloudflare")}</span>
                    <span className="mono caption muted">{tunnel.data?.state || tr("Nie sprawdzono")}</span>
                  </span>
                  <span className="muted caption">{tr("Własny tunel cloudflared skonfigurowany na tym Macu.")}</span>
                </span>
              </button>

              {routeChoice === "tailscale" && (
                <div className="row wrap">
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      void run(async () => {
                        const s = await remoteNative.tailscale();
                        setTailscaleText([s.state, s.name, ...s.addresses].filter(Boolean).join(" · "));
                      })
                    }
                  >
                    {tr("Sprawdź lokalny Tailscale")}
                  </button>
                </div>
              )}

              {routeChoice === "cloudflare" && (
                <div className="row wrap">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void run(api.cloudflaredStart)}>
                    {tr("Uruchom zapisany tunel")}
                  </button>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void run(api.cloudflaredStop)}>
                    {tr("Zatrzymaj tunel")}
                  </button>
                </div>
              )}

              <details className="remote-adv">
                <summary>{tr("Własny przekaźnik iroh / nazwa tunelu Cloudflare")}</summary>
                <form
                  className="stack"
                  style={{ gap: 10, paddingTop: 10 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await api.setRemoteSettings({
                        relayUrl: relay === null ? settings.data?.relayUrl ?? null : relay.trim() || null,
                        cloudflareTunnel: tunnelName === null ? settings.data?.cloudflareTunnel ?? null : tunnelName.trim() || null,
                      });
                      setNotice(tr("Zapisano ustawienia połączenia."));
                    });
                  }}
                >
                  <label className="lbl">
                    {tr("Własny przekaźnik iroh (puste: publiczny)")}
                    <input
                      className="field"
                      value={relay ?? settings.data?.relayUrl ?? ""}
                      onChange={(e) => setRelay(e.target.value)}
                      placeholder={settings.data?.relayUrl || "https://"}
                    />
                  </label>
                  <label className="lbl">
                    {tr("Nazwa skonfigurowanego tunelu Cloudflare")}
                    <input
                      className="field"
                      value={tunnelName ?? settings.data?.cloudflareTunnel ?? ""}
                      onChange={(e) => setTunnelName(e.target.value)}
                      placeholder={settings.data?.cloudflareTunnel || ""}
                    />
                  </label>
                  <div>
                    <button type="submit" className="btn-primary btn-sm">
                      {tr("Zapisz połączenie")}
                    </button>
                  </div>
                </form>
              </details>
            </section>

            <section className="surface card stack" style={{ gap: 12 }}>
              <div className="between">
                <h2 className="subheading">{tr("Powiadomienia na telefon")}</h2>
                <span className={pushBadge === "Gotowe" || pushBadge === "ntfy" ? "badge badge--emerald" : "badge"}>{tr(pushBadge)}</span>
              </div>
              <p className="caption muted">
                {tr("Tylko ogólne komunikaty bez treści rozmów i ścieżek. Zgody zatwierdzasz dopiero w aplikacji.")}
              </p>

              <div className="stack" style={{ gap: 8 }}>
                <div className="between" style={{ fontSize: 12 }}>
                  <span>{tr("O czym telefon powiadamia")}</span>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "notices" } as never })}>{tr("Wybierz w Opcjach")}</button>
                </div>
                {EVENTS.map(([id, label]) => {
                  const checked = !!push.data?.preferences.events.includes(id);
                  return (
                    <label className="between" key={id} style={{ fontSize: 12, cursor: "pointer" }}>
                      <span>{tr(label)}</span>
                      <button
                        type="button"
                        className="switch"
                        role="switch"
                        aria-checked={checked}
                        onClick={() =>
                          void savePreference({
                            events: !checked
                              ? [...(push.data?.preferences.events || []), id]
                              : (push.data?.preferences.events || []).filter((v) => v !== id),
                          })
                        }
                      />
                    </label>
                  );
                })}
                <label className="between" style={{ fontSize: 12, cursor: "pointer", paddingTop: 4 }}>
                  <span>{tr("Cisza nocna")}</span>
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    aria-checked={!!push.data?.preferences.quiet}
                    onClick={() => void savePreference({ quiet: !push.data?.preferences.quiet })}
                  />
                </label>
                {push.data?.preferences.quiet && (
                  <div className="row wrap" style={{ gap: 10 }}>
                    <label className="lbl">
                      {tr("Od")}
                      <input
                        className="field"
                        type="time"
                        value={minuteInput(push.data.preferences.quietStart)}
                        onChange={(e) => {
                          if (e.target.value) void savePreference({ quietStart: minuteValue(e.target.value) });
                        }}
                      />
                    </label>
                    <label className="lbl">
                      {tr("Do")}
                      <input
                        className="field"
                        type="time"
                        value={minuteInput(push.data.preferences.quietEnd)}
                        onChange={(e) => {
                          if (e.target.value) void savePreference({ quietEnd: minuteValue(e.target.value) });
                        }}
                      />
                    </label>
                  </div>
                )}
              </div>

              <hr className="hr" />
              <AppleMain phones={applePhones.length} run={run} />
              <p className="caption muted">
                <span className="ui-strong">Android</span> · {tr("Dostaje powiadomienia przez połączenie z Deskiem. Nic nie ustawiasz.")}
              </p>
              <div className="row wrap" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={!deviceList.length}
                  onClick={() => void run(async () => setNotice(deliveryLabel(await remoteNative.testPush(), tr)))}
                >
                  {tr("Wyślij próbne")}
                </button>
              </div>
              {push.data?.lastDelivery && (
                <p role="status" className="mono-caption muted">
                  {deliveryLabel(push.data.lastDelivery, tr)}
                </p>
              )}

              <details className="remote-adv">
                <summary>{tr(appleKey.data?.server ?"Zaawansowane: własny klucz Apple, ntfy i e-mail" : "Zaawansowane: własny serwer ntfy i e-mail")}</summary>
                <div className="stack" style={{ gap: 12, paddingTop: 10 }}>
                  <AppleAdvanced phones={applePhones.length} run={run} />
                  <form
                    className="stack"
                    style={{ gap: 8 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        if (!push.data || !pushConsent) return;
                        await remoteNative.savePush({
                          server: server.trim() || push.data.server,
                          token: token || null,
                          preferences: push.data.preferences,
                        });
                        setToken("");
                        setPushConsent(false);
                        setNotice(tr("Zapisano. Włącz powiadomienia przy wybranym urządzeniu."));
                      });
                    }}
                  >
                    <label className="lbl">
                      {tr("Serwer ntfy (HTTPS)")}
                      <input className="field" placeholder="https://notify.example.com" value={server} onChange={(e) => setServer(e.target.value)} />
                    </label>
                    {push.data?.server && <span className="mono-caption muted">{push.data.server}</span>}
                    <label className="lbl">
                      {tr("Token publikowania (opcjonalny)")}
                      <input
                        className="field"
                        type="password"
                        autoComplete="off"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder={push.data?.hasToken ? tr("Zapisany. Puste pole zachowuje sekret.") : ""}
                      />
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={pushConsent} onChange={(e) => setPushConsent(e.target.checked)} />
                      {tr("Zezwalam na wysyłanie ogólnych powiadomień do tego serwera.")}
                    </label>
                    <div className="row wrap" style={{ gap: 8 }}>
                      <button type="submit" className="btn-primary btn-sm" disabled={!push.data || !pushConsent}>
                        {tr("Zapisz ntfy")}
                      </button>
                    </div>
                  </form>

                  <hr className="hr" />

                  <div className="stack" style={{ gap: 8 }}>
                    {push.data?.channels
                      .filter((c) => c.kind === MAIL_CHANNEL)
                      .map((c) => (
                        <label className="check" key={c.kind}>
                          <input
                            type="checkbox"
                            disabled={!c.configured}
                            checked={c.enabled}
                            onChange={(e) => void run(() => remoteNative.channel({ kind: c.kind, enabled: e.target.checked }))}
                          />
                          {tr("E-mail (bramka HTTP)")} · <span className="muted">{c.configured ? tr("skonfigurowany") : tr("brak konfiguracji")}</span>
                        </label>
                      ))}
                    <form
                      className="stack"
                      style={{ gap: 8 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run(async () => {
                          if (!channelConsent) return;
                          await remoteNative.channel({ kind: MAIL_CHANNEL, enabled: true, endpoint, token: channelToken });
                          setEndpoint("");
                          setChannelToken("");
                          setChannelConsent(false);
                        });
                      }}
                    >
                      <label className="lbl">
                        {tr("Adres HTTPS bramki e-mail")}
                        <input className="field" type="password" autoComplete="off" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
                      </label>
                      <label className="lbl">
                        {tr("Token Bearer (opcjonalny)")}
                        <input className="field" type="password" autoComplete="off" value={channelToken} onChange={(e) => setChannelToken(e.target.value)} />
                      </label>
                      <label className="check">
                        <input type="checkbox" checked={channelConsent} onChange={(e) => setChannelConsent(e.target.checked)} />
                        {tr("Zezwalam na ogólne powiadomienia do tego kanału.")}
                      </label>
                      <div>
                        <button type="submit" className="btn-primary btn-sm" disabled={!channelConsent || !endpoint.trim()}>
                          {tr("Zapisz i włącz kanał")}
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              </details>
            </section>
          </div>

          {/* Collapsible SSH & Remote Hosts section so it doesn't clutter the phone screen */}
          <details className="surface card remote-fold">
            <summary className="between">
              <span className="subheading">
                {tr("Maszyny SSH i zdalne hosty")}
                {servers.data?.hosts.length ? <span className="badge mono" style={{ marginLeft: 8 }}>{servers.data.hosts.length}</span> : null}
              </span>
              <span className="caption muted">{tr("Rozwiń, aby dodać lub połączyć przez SSH")}</span>
            </summary>
            <div className="stack" style={{ gap: 12, paddingTop: 12 }}>
              {!servers.data?.hosts.length && <p className="body muted">{tr("Nie ma zapisanych hostów.")}</p>}
              <div className="list">
                {servers.data?.hosts.map((h) => (
                  <div className="remote-row row wrap" key={h.alias}>
                    <div className="grow">
                      <strong>{h.alias}</strong>
                      <div className="mono-caption muted">
                        {h.user ? `${h.user}@` : ""}
                        {h.hostName || h.alias}:{h.port}
                      </div>
                      {hostStatus[h.alias] && (
                        <span role="status" className="badge">
                          {hostStatus[h.alias]}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        void run(async () => {
                          const r = await remoteNative.testHost(h.alias);
                          setHostStatus((s) => ({ ...s, [h.alias]: r.code }));
                        })
                      }
                    >
                      {tr("Sprawdź SSH")}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        void run(async () => {
                          const command = await remoteNative.sshCommand(h.alias);
                          const b = await api.bootstrap();
                          await desk.openProjectSession(b.home, "shell", { input: command });
                          void navigate({ to: SCREEN_ROUTE.sesje });
                        })
                      }
                    >
                      {tr("Otwórz sesję SSH")}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-sm remote-disconnect"
                      onClick={() => setAsking(`host:${h.alias}`)}
                    >
                      {tr("Usuń z listy")}
                    </button>
                    {asking === `host:${h.alias}` && (
                      <AskFirst
                        label={`${tr("Usuń z listy")} · ${h.alias}`}
                        question={tr("Usunąć host z listy? Pliki OpenSSH i działające sesje zostają.")}
                        yes={tr("Tak, usuń")}
                        busy={busy}
                        onNo={() => setAsking("")}
                        onYes={() => {
                          setAsking("");
                          void run(() => remoteNative.removeHost(h.alias));
                        }}
                      />
                    )}
                  </div>
                ))}
              </div>
              <form
                className="remote-form-grid"
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await remoteNative.addHost({
                      alias: host.trim(),
                      hostName: host.trim(),
                      user: user.trim() || null,
                      port: Number(port),
                      identityFile: identity.trim() || null,
                      proxyJump: null,
                      tags: [],
                      services: [],
                    });
                    setHost("");
                    setUser("");
                    setIdentity("");
                  });
                }}
              >
                <label className="lbl">
                  {tr("Host")}
                  <input className="field" required value={host} onChange={(e) => setHost(e.target.value)} />
                </label>
                <label className="lbl">
                  {tr("Użytkownik")}
                  <input className="field" value={user} onChange={(e) => setUser(e.target.value)} />
                </label>
                <label className="lbl">
                  {tr("Port")}
                  <input className="field" type="number" min="1" max="65535" value={port} onChange={(e) => setPort(e.target.value)} />
                </label>
                <label className="lbl">
                  {tr("Ścieżka klucza (opcjonalna)")}
                  <input className="field" value={identity} onChange={(e) => setIdentity(e.target.value)} />
                </label>
                <button type="submit" className="btn-primary btn-sm">
                  {tr("Dodaj host")}
                </button>
              </form>
              <ServeHosts />
            </div>
          </details>
        </fieldset>
      </div>
    </div>
  );
}
