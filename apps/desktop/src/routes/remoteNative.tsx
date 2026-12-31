import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AgentAvatar, Badge, Button, Card, Check, Input, Label, listMotion, Switch } from "@desk2/ui";
import { ChevronDown, CircleAlert, CircleCheck, RefreshCw, Smartphone, Terminal } from "lucide-react";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { SCREEN_ROUTE } from "@/lib/nav";
import { useTr } from "@/dc/useTr";
import { PhoneApps } from "@/components/PhoneApps";
import type { RemoteDevice } from "@desk2/protocol";
import { PeerSection } from "@/peer/PeerParts";
import { ROUTES } from "@/peer/peerWords";
import { qrFor } from "./remoteModel";
import { AskFirst } from "@/components/AskFirst";
import { AppleAdvanced, AppleMain, useAppleKey } from "./remoteApple";
import { ServeHosts } from "./remoteServe";
import { deliveryLabel, minuteInput, minuteValue, phoneNoticeHelp, remoteNative, rightsOf, tunnelText, type PushEvent } from "./remoteNativeApi";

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

const phonesOf = (all: RemoteDevice[]) => all.filter((d) => d.kind !== "computer");

const Dot = ({ on }: { on: boolean }) => <span className={on ? "dot dot--emerald" : "dot"} aria-hidden="true" />;

/** What a click unfolds: the arrow says that there is something under the words. */
function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="remote-adv">
      <summary><ChevronDown size={14} className="remote-chev" aria-hidden="true" />{title}</summary>
      {children}
    </details>
  );
}

/** A drawing of a phone, with what Desk really knows about it. */
function Phone({ kind, name, note, corner, title, badge, children }: {
  kind: "ios" | "android"; name: string; note: string; corner: string; title: ReactNode; badge: ReactNode; children: ReactNode;
}) {
  return (
    <div className="remote-phone">
      <div className={`device device--${kind}`} data-theme="obsidian">
        <div className="status">
          <span className="mono">{new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          <span className="mono muted">{corner}</span>
        </div>
        <div className="appbar">
          <span className="row">{title}</span>
          {badge}
        </div>
        <div className="remote-mobile">{children}</div>
        <div className="remote-edge"><i /></div>
      </div>
      <span className="row ui-strong">
        {name} <span className="muted caption">· {note}</span>
      </span>
    </div>
  );
}

export function NativeRemoteView() {
  const tr = useTr();
  const desk = useDesk();
  const qc = useQueryClient();
  const [unitsMotion] = useState(() => listMotion(".remote-unit"));
  const navigate = useNavigate();

  /** Which action runs; empty: none. Its own button shows the circle. */
  const [doing, setDoing] = useState("");
  const busy = doing !== "";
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
  const [tailscaleText, setTailscaleText] = useState<string | null>(null);
  const [hostStatus, setHostStatus] = useState<Record<string, string>>({});
  const [routeChoice, setRouteChoice] = useState<"relay" | "tailscale" | "cloudflare">("relay");
  /** What the page asks about before it goes: `phone:<id>` or `host:<alias>`. */
  const [asking, setAsking] = useState("");
  const [pairing, setPairing] = useState<{ payload: string; expiresAt: number } | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const info = useQuery({ queryKey: ["remote-info"], queryFn: api.remoteStatus, refetchInterval: 5000 });
  // The computers have a section of their own, at the end.
  const devices = useQuery({ queryKey: ["remote-devices"], queryFn: api.remoteDevices, refetchInterval: 5000, select: phonesOf });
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

  const run = async (action: () => Promise<unknown>, what = "other") => {
    if (busy) return;
    setDoing(what);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setDoing("");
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
  const routeWord = (d: RemoteDevice) => (d.route ? tr(ROUTES[d.route.kind]) : tr("offline"));

  const ways: { id: typeof routeChoice; name: string; note: string; state?: string; recommended?: boolean; address?: string | null }[] = [
    { id: "relay", name: "Desk Relay E2E", note: tr("Działa od razu bez konfiguracji routera. Cały ruch jest szyfrowany end-to-end (iroh)."), recommended: true, address: settings.data?.relayUrl },
    { id: "tailscale", name: "Tailscale", note: tr("Bezpośrednia sieć prywatna WireGuard między Twoimi urządzeniami."), state: tailscaleText ?? tr("Nie sprawdzono") },
    { id: "cloudflare", name: tr("Tunel Cloudflare"), note: tr("Własny tunel cloudflared skonfigurowany na tym Macu."), state: tunnel.data ? tunnelText(tunnel.data.state, tr) : tr("Nie sprawdzono") },
  ];

  return (
    <div className="scr stage-bg desk-remote">
      <div className="page">
        <header className="page-head">
          <h1 className="hero-title">{tr("Zdalnie i telefon")}</h1>
          <div className="row">
            <Dot on={onlineCount > 0} />
            <span className="remote-num">{onlineCount} online</span>
            <span className="subtle">·</span>
            <span className="muted">
              {tr("Sparowane urządzenia")} <span className="remote-num">{deviceList.length}</span>
            </span>
          </div>
        </header>

        {(error || loadError) && (
          <div role="alert" className="remote-note" data-tone="bad">
            <CircleAlert size={16} aria-hidden="true" />
            <span>{error || String(loadError)}</span>
          </div>
        )}
        {notice && (
          <p role="status" className="remote-note" data-tone="ok">
            <CircleCheck size={16} aria-hidden="true" />
            <span>{notice}</span>
          </p>
        )}

        <fieldset disabled={busy || desk.locked} className="remote-body">
          {/* Mockup hero 2-column grid: QR + Paired Devices on left, iOS/Android Phone Studio on right */}
          <div className="remote-grid">
            <div className="remote-side">
              <Card className="remote-pair" role="region" aria-labelledby="remote-pair-title">
                <div className="qr" data-theme="light">
                  {qr && cd && !cd.expired ? (
                    <svg viewBox={qr.view} shapeRendering="crispEdges" role="img" aria-label={tr("Kod QR do parowania telefonu")}>
                      <rect width="100%" height="100%" fill="white" />
                      <path d={qr.path} fill="black" />
                    </svg>
                  ) : (
                    <span className="ui-strong remote-qr-word">{cd?.expired ? tr("Kod wygasł") : tr("Kliknij Nowy kod")}</span>
                  )}
                </div>

                <div className="stack">
                  <div className="row wrap">
                    <h2 className="subheading" id="remote-pair-title">{tr("Zeskanuj, aby sparować")}</h2>
                    <span className="mono muted caption">· E2E X25519</span>
                  </div>

                  <div className="row wrap">
                    {cd && !cd.expired && (
                      <span className="row muted">
                        {tr("Wygasa za")} <span className="remote-left">{cd.text}</span>
                      </span>
                    )}
                    <Button
                      size="sm"
                      busy={doing === "code"}
                      onClick={() =>
                        void run(async () => {
                          // The click also ends "Wyłącz"; a code asked for by the page itself does not.
                          await api.remoteStart();
                          const next = await api.remotePairing();
                          setPairing(next);
                          setNowSec(Math.floor(Date.now() / 1000));
                        }, "code")
                      }
                    >
                      {doing !== "code" && <RefreshCw size={12} aria-hidden="true" />} {tr("Nowy kod")}
                    </Button>
                    {running && (
                      <Button
                        size="sm"
                        busy={doing === "stop"}
                        onClick={() =>
                          void run(async () => {
                            await api.remoteStop();
                            setPairing(null);
                          }, "stop")
                        }
                      >
                        {tr("Wyłącz")}
                      </Button>
                    )}
                  </div>

                  <div className="row wrap">
                    <Badge variant={running ? "success" : "default"}><Dot on={running} />{tr("Bezpośrednio w LAN")}</Badge>
                    <Badge variant={running ? "success" : "default"}><Dot on={running} />Desk Relay E2E</Badge>
                  </div>

                  <p className="muted caption">
                    {tr("Bez haseł i konta w chmurze: klucze zostają w pęku kluczy iOS i w Android Keystore.")}
                  </p>
                  <p className="muted caption">
                    {tr("Po awarii Deska, który był zablokowany, telefony i inne komputery połączą się dopiero, gdy odblokujesz Deska albo otworzysz ten ekran.")}
                  </p>
                  <PhoneApps />
                </div>
              </Card>

              <Card className="remote-devices" role="region" aria-labelledby="remote-devices-title">
                <div className="between">
                  <h2 className="subheading" id="remote-devices-title">{tr("Sparowane urządzenia")}</h2>
                  {deviceList.length > 0 && <Badge className="remote-num">{deviceList.length}</Badge>}
                </div>
                <div className="list" ref={unitsMotion}>
                  {deviceList.map((d) => {
                    const rights = rightsOf(d);
                    const help = phoneNoticeHelp(d, push.data);
                    return (
                      <div className="remote-unit" key={d.nodeId} data-row={d.nodeId}>
                        <div className="row remote-unit-head">
                          <span className="remote-icon">
                            <Smartphone size={18} aria-hidden="true" />
                          </span>
                          <div className="grow">
                            <strong className="ui-strong remote-name">{d.name}</strong>
                            <span className="row caption muted">
                              <Dot on={!!d.route} />
                              <span>{routeWord(d)} · <span className="mono">{d.nodeId.slice(0, 8)}</span></span>
                            </span>
                          </div>
                          <Button variant="destructive" size="sm" aria-label={`${tr("Odłącz")} · ${d.name}`} onClick={() => setAsking(`phone:${d.nodeId}`)}>
                            {tr("Odłącz")}
                          </Button>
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

                        <div className="remote-perms">
                          {(push.data?.server || applePhones.includes(d.nodeId) || push.data?.direct?.[d.nodeId] !== undefined) && (
                            <label className="row">
                              <Switch
                                checked={!!push.data?.devices[d.nodeId]}
                                label={`${d.name} · ${tr("Powiadomienia")}`}
                                onChange={(on) => void run(() => remoteNative.device(d.nodeId, on))}
                              />
                              <span>{tr("Powiadomienia")}</span>
                            </label>
                          )}
                          {RIGHTS.map(([right, label]) => (
                            <label key={right} className="row">
                              <Switch
                                checked={!!rights[right]}
                                label={`${d.name} · ${tr(label)}`}
                                onChange={(on) => void run(() => remoteNative.rights(d.nodeId, { ...rights, [right]: on }))}
                              />
                              <span>{tr(label)}</span>
                            </label>
                          ))}
                          {help && <p>{tr(help)}</p>}
                          {rights.unlock && (
                            <p>{tr("Hasło wpisujesz na telefonie za każdym razem. Desk go nie zapisuje i wpisuje je tylko na ekranie blokady Maca.")}</p>
                          )}
                          {rights.screen && (
                            <p>{tr("Kto steruje myszą i klawiaturą, może na tym komputerze wszystko, także zmienić te przełączniki.")}</p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {!deviceList.length && !devices.error && (
                    <div className="remote-idle muted" role="status">
                      {devices.isPending ? tr("Wczytuję…") : (
                        <>
                          <AgentAvatar id="bot-blob-blue" size={48} state="asleep" />
                          {tr("Zeskanuj kod telefonem, aby dodać urządzenie.")}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </Card>
            </div>

            {/* Right phone studio preview matching the mockup — strictly real live data */}
            <section className="surface remote-studio" aria-label={tr("Podgląd telefonów")}>
              <div className="remote-phones">
                <Phone
                  kind="ios"
                  name="iPhone"
                  note="iOS"
                  corner="P2P"
                  title={<><Terminal size={15} aria-hidden="true" /><strong className="section">Desk</strong></>}
                  badge={<Badge variant={iosDevice?.route ? "success" : "default"}>{iosDevice?.route ? routeWord(iosDevice) : tr("gotowy")}</Badge>}
                >
                  {iosDevice ? (
                    <div className="surface remote-box">
                      <strong className="ui-strong">{iosDevice.name}</strong>
                      <span className="caption muted">
                        {iosDevice.route ? `${tr("Połączono")}: ${routeWord(iosDevice)}` : tr("Sparowany · offline")}
                      </span>
                      <span className="caption">
                        {tr("Aktywne sesje")}: <span className="remote-num">{activeSessionsCount}</span>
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
                </Phone>
                <Phone
                  kind="android"
                  name="Android"
                  note="E2E"
                  corner="E2E"
                  title={<><Dot on={running} /><strong className="section">Terminal</strong></>}
                  badge={<Badge>iroh</Badge>}
                >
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
                </Phone>
              </div>

              <div className="remote-state between" role="status">
                <div className="row wrap">
                  <Dot on={running} />
                  <span className="ui-strong">{running ? tr("P2P działa") : tr("P2P wyłączone")}</span>
                  <span className="subtle">·</span>
                  <span className="muted caption">
                    {tr("Sesje")}: <span className="remote-num">{activeSessionsCount}</span>
                  </span>
                </div>
                <Badge>{tunnel.data?.state === "running" ? tr("Tunel Cloudflare") : "iroh"}</Badge>
              </div>
            </section>
          </div>

          {/* Lower 2-column grid matching mockup: Połączenie spoza domu + Powiadomienia na telefon */}
          <div className="remote-net">
            <Card className="stack" role="region" aria-labelledby="remote-ways-title">
              <div className="between wrap">
                <h2 className="subheading" id="remote-ways-title">{tr("Połączenie spoza domu")}</h2>
                <span className="row">
                  <Dot on={running} />
                  <span className="muted caption">{tunnel.data?.state === "running" ? tr("Tunel Cloudflare") : "Desk Relay E2E"}</span>
                </span>
              </div>
              <p className="muted caption">
                {tr("W tej samej sieci telefon łączy się bezpośrednio. Poza domem Desk używa szyfrowanego iroh P2P lub wybranego tunelu.")}
              </p>

              {ways.map((way) => (
                <button key={way.id} type="button" className="net-opt" aria-pressed={routeChoice === way.id} onClick={() => setRouteChoice(way.id)}>
                  <span className="radio" />
                  <span className="grow net-text">
                    <span className="between wrap">
                      <span className="row">
                        <span className="ui-strong">{way.name}</span>
                        {way.recommended && <Badge>{tr("Zalecane")}</Badge>}
                      </span>
                      {way.state && <span className="caption muted">{way.state}</span>}
                    </span>
                    <span className="muted caption">{way.note}</span>
                    {way.address && <span className="mono subtle caption">{way.address}</span>}
                  </span>
                </button>
              ))}

              {routeChoice === "tailscale" && (
                <div className="row wrap">
                  <Button
                    size="sm"
                    busy={doing === "tailscale"}
                    onClick={() =>
                      void run(async () => {
                        const s = await remoteNative.tailscale();
                        setTailscaleText([s.state, s.name, ...s.addresses].filter(Boolean).join(" · "));
                      }, "tailscale")
                    }
                  >
                    {tr("Sprawdź lokalny Tailscale")}
                  </Button>
                </div>
              )}

              {routeChoice === "cloudflare" && (
                <div className="row wrap">
                  <Button size="sm" busy={doing === "tunnel-on"} onClick={() => void run(api.cloudflaredStart, "tunnel-on")}>
                    {tr("Uruchom zapisany tunel")}
                  </Button>
                  <Button size="sm" busy={doing === "tunnel-off"} onClick={() => void run(api.cloudflaredStop, "tunnel-off")}>
                    {tr("Zatrzymaj tunel")}
                  </Button>
                </div>
              )}

              <More title={tr("Własny przekaźnik iroh / nazwa tunelu Cloudflare")}>
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await api.setRemoteSettings({
                        relayUrl: relay === null ? settings.data?.relayUrl ?? null : relay.trim() || null,
                        cloudflareTunnel: tunnelName === null ? settings.data?.cloudflareTunnel ?? null : tunnelName.trim() || null,
                      });
                      setNotice(tr("Zapisano ustawienia połączenia."));
                    }, "ways");
                  }}
                >
                  <Label>
                    {tr("Własny przekaźnik iroh (puste: publiczny)")}
                    <Input
                      value={relay ?? settings.data?.relayUrl ?? ""}
                      onChange={(e) => setRelay(e.target.value)}
                      placeholder={settings.data?.relayUrl || "https://"}
                    />
                  </Label>
                  <Label>
                    {tr("Nazwa skonfigurowanego tunelu Cloudflare")}
                    <Input
                      value={tunnelName ?? settings.data?.cloudflareTunnel ?? ""}
                      onChange={(e) => setTunnelName(e.target.value)}
                      placeholder={settings.data?.cloudflareTunnel || ""}
                    />
                  </Label>
                  <div>
                    <Button type="submit" variant="primary" size="sm" busy={doing === "ways"}>
                      {tr("Zapisz połączenie")}
                    </Button>
                  </div>
                </form>
              </More>
            </Card>

            <Card className="stack" role="region" aria-labelledby="remote-push-title">
              <div className="between">
                <h2 className="subheading" id="remote-push-title">{tr("Powiadomienia na telefon")}</h2>
                <Badge variant={pushBadge === "Gotowe" || pushBadge === "ntfy" ? "success" : "default"}>{tr(pushBadge)}</Badge>
              </div>
              <p className="caption muted">
                {tr("Tylko ogólne komunikaty bez treści rozmów i ścieżek. Zgody zatwierdzasz dopiero w aplikacji.")}
              </p>

              <div className="remote-prefs">
                <div className="between wrap">
                  <span>{tr("O czym telefon powiadamia")}</span>
                  <Button size="sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "notices" } as never })}>{tr("Ustawienia powiadomień")} →</Button>
                </div>
                {EVENTS.map(([id, label]) => (
                  <label className="between" key={id}>
                    <span>{tr(label)}</span>
                    <Switch
                      checked={!!push.data?.preferences.events.includes(id)}
                      label={tr(label)}
                      onChange={(on) =>
                        void savePreference({
                          events: on
                            ? [...(push.data?.preferences.events || []), id]
                            : (push.data?.preferences.events || []).filter((v) => v !== id),
                        })
                      }
                    />
                  </label>
                ))}
                <label className="between">
                  <span>{tr("Cisza nocna")}</span>
                  <Switch checked={!!push.data?.preferences.quiet} label={tr("Cisza nocna")} onChange={(quiet) => void savePreference({ quiet })} />
                </label>
                {push.data?.preferences.quiet && (
                  <div className="row wrap remote-hours">
                    <Label>
                      {tr("Od")}
                      <Input
                        type="time"
                        value={minuteInput(push.data.preferences.quietStart)}
                        onChange={(e) => {
                          if (e.target.value) void savePreference({ quietStart: minuteValue(e.target.value) });
                        }}
                      />
                    </Label>
                    <Label>
                      {tr("Do")}
                      <Input
                        type="time"
                        value={minuteInput(push.data.preferences.quietEnd)}
                        onChange={(e) => {
                          if (e.target.value) void savePreference({ quietEnd: minuteValue(e.target.value) });
                        }}
                      />
                    </Label>
                  </div>
                )}
              </div>

              <hr className="hr" />
              <AppleMain phones={applePhones.length} run={run} />
              <p className="caption muted">
                <span className="ui-strong">Android</span> · {tr("Dostaje powiadomienia przez połączenie z Deskiem. Nic nie ustawiasz.")}
              </p>
              <div className="row wrap">
                <Button
                  size="sm"
                  disabled={!deviceList.length}
                  busy={doing === "test"}
                  onClick={() => void run(async () => setNotice(deliveryLabel(await remoteNative.testPush(), tr)), "test")}
                >
                  {tr("Wyślij próbne")}
                </Button>
              </div>
              {push.data?.lastDelivery && (
                <p role="status" className="caption muted">
                  {deliveryLabel(push.data.lastDelivery, tr)}
                </p>
              )}

              <More title={tr(appleKey.data?.server ? "Zaawansowane: własny klucz Apple, ntfy i e-mail" : "Zaawansowane: własny serwer ntfy i e-mail")}>
                <div className="stack">
                  <AppleAdvanced phones={applePhones.length} run={run} />
                  <form
                    className="stack"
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
                      }, "ntfy");
                    }}
                  >
                    <Label>
                      {tr("Serwer ntfy (HTTPS)")}
                      <Input placeholder="https://notify.example.com" value={server} onChange={(e) => setServer(e.target.value)} />
                    </Label>
                    {push.data?.server && <span className="mono-caption muted remote-long">{push.data.server}</span>}
                    <Label>
                      {tr("Token publikowania (opcjonalny)")}
                      <Input
                        type="password"
                        autoComplete="off"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder={push.data?.hasToken ? tr("Zapisany. Puste pole zachowuje sekret.") : ""}
                      />
                    </Label>
                    <Check checked={pushConsent} onChange={(e) => setPushConsent(e.target.checked)}>
                      {tr("Zezwalam na wysyłanie ogólnych powiadomień do tego serwera.")}
                    </Check>
                    <div>
                      <Button type="submit" variant="primary" size="sm" busy={doing === "ntfy"} disabled={!push.data || !pushConsent}>
                        {tr("Zapisz ntfy")}
                      </Button>
                    </div>
                  </form>

                  <hr className="hr" />

                  {push.data?.channels
                    .filter((c) => c.kind === MAIL_CHANNEL)
                    .map((c) => (
                      <Check
                        key={c.kind}
                        disabled={!c.configured}
                        checked={c.enabled}
                        onChange={(e) => void run(() => remoteNative.channel({ kind: c.kind, enabled: e.target.checked }))}
                      >
                        <span>{tr("E-mail (bramka HTTP)")} · <span className="muted">{c.configured ? tr("skonfigurowany") : tr("brak konfiguracji")}</span></span>
                      </Check>
                    ))}
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        if (!channelConsent) return;
                        await remoteNative.channel({ kind: MAIL_CHANNEL, enabled: true, endpoint, token: channelToken });
                        setEndpoint("");
                        setChannelToken("");
                        setChannelConsent(false);
                      }, "mail");
                    }}
                  >
                    <Label>
                      {tr("Adres HTTPS bramki e-mail")}
                      <Input type="password" autoComplete="off" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
                    </Label>
                    <Label>
                      {tr("Token Bearer (opcjonalny)")}
                      <Input type="password" autoComplete="off" value={channelToken} onChange={(e) => setChannelToken(e.target.value)} />
                    </Label>
                    <Check checked={channelConsent} onChange={(e) => setChannelConsent(e.target.checked)}>
                      {tr("Zezwalam na ogólne powiadomienia do tego kanału.")}
                    </Check>
                    <div>
                      <Button type="submit" variant="primary" size="sm" busy={doing === "mail"} disabled={!channelConsent || !endpoint.trim()}>
                        {tr("Zapisz i włącz kanał")}
                      </Button>
                    </div>
                  </form>
                </div>
              </More>
            </Card>
          </div>

          {/* Collapsible SSH & Remote Hosts section so it doesn't clutter the phone screen */}
          <details className="surface card remote-fold">
            <summary className="between wrap">
              <span className="row">
                <ChevronDown size={16} className="remote-chev" aria-hidden="true" />
                <span className="subheading">{tr("Maszyny SSH i zdalne hosty")}</span>
                {servers.data?.hosts.length ? <Badge className="remote-num">{servers.data.hosts.length}</Badge> : null}
              </span>
              <span className="caption muted">{tr("Rozwiń, aby dodać lub połączyć przez SSH")}</span>
            </summary>
            <div className="stack remote-ssh">
              {servers.data && !servers.data.hosts.length && <p className="muted">{tr("Nie ma zapisanych hostów.")}</p>}
              <div className="list">
                {servers.data?.hosts.map((h) => (
                  <div className="remote-row row wrap" key={h.alias}>
                    <div className="grow">
                      <strong className="ui-strong">{h.alias}</strong>
                      <div className="mono-caption muted">
                        {h.user ? `${h.user}@` : ""}
                        {h.hostName || h.alias}:{h.port}
                      </div>
                      {hostStatus[h.alias] && <Badge role="status">{hostStatus[h.alias]}</Badge>}
                    </div>
                    <Button
                      size="sm"
                      busy={doing === `ssh:${h.alias}`}
                      onClick={() =>
                        void run(async () => {
                          const r = await remoteNative.testHost(h.alias);
                          setHostStatus((s) => ({ ...s, [h.alias]: r.code }));
                        }, `ssh:${h.alias}`)
                      }
                    >
                      {tr("Sprawdź SSH")}
                    </Button>
                    <Button
                      size="sm"
                      busy={doing === `open:${h.alias}`}
                      onClick={() =>
                        void run(async () => {
                          const command = await remoteNative.sshCommand(h.alias);
                          const b = await api.bootstrap();
                          await desk.openProjectSession(b.home, "shell", { input: command });
                          void navigate({ to: SCREEN_ROUTE.sesje });
                        }, `open:${h.alias}`)
                      }
                    >
                      {tr("Otwórz sesję SSH")}
                    </Button>
                    <Button variant="destructive" size="sm" onClick={() => setAsking(`host:${h.alias}`)}>
                      {tr("Usuń z listy")}
                    </Button>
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
                  }, "host");
                }}
              >
                <Label>
                  {tr("Host")}
                  <Input required value={host} onChange={(e) => setHost(e.target.value)} />
                </Label>
                <Label>
                  {tr("Użytkownik")}
                  <Input value={user} onChange={(e) => setUser(e.target.value)} />
                </Label>
                <Label>
                  {tr("Port")}
                  <Input type="number" min="1" max="65535" value={port} onChange={(e) => setPort(e.target.value)} />
                </Label>
                <Label>
                  {tr("Ścieżka klucza (opcjonalna)")}
                  <Input value={identity} onChange={(e) => setIdentity(e.target.value)} />
                </Label>
                <Button type="submit" variant="primary" busy={doing === "host"}>
                  {tr("Dodaj host")}
                </Button>
              </form>
              <hr className="hr" />
              <ServeHosts />
            </div>
          </details>
          <PeerSection />
        </fieldset>
      </div>
    </div>
  );
}
