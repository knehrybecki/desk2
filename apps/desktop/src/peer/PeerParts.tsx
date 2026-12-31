import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, ChevronDown, ChevronsUpDown, Folder, GitBranch, Globe, Laptop, Monitor, MonitorOff, NotebookPen, RefreshCw, Settings2 } from "lucide-react";
import type { PeerComputer, PeerLinkAsk, PeerRights, RemoteDevice } from "@desk2/protocol";
import { Dialog } from "@/components/ui/dialog";
import { AskFirst } from "@/components/AskFirst";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { isLinux, isMac } from "@/lib/platform";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { remoteNative, rightsOf } from "@/routes/remoteNativeApi";
import { faultOf, peersApi, type PeerShown } from "./peerApi";
import { lookers } from "./lookers";
import type { PeerLink } from "./peerLink";
import { fixtureCode, fixtureDialog } from "./peerFixture";
import { useDevicesHere, usePeers, usePeerState, type Peers } from "./peers";
import { backHere, backText, fill, HERE, OS_NAMES, ROUTES, seconds, waitsText, whenText, worksText } from "./peerWords";
import "./peer.css";

const Icon = ({ os, off, size = 16 }: { os: PeerComputer["os"]; off?: boolean; size?: number }) =>
  off ? <MonitorOff size={size} aria-hidden="true" /> : os === "macos" ? <Laptop size={size} aria-hidden="true" /> : <Monitor size={size} aria-hidden="true" />;
const hereOs = (): PeerComputer["os"] => (isMac() ? "macos" : isLinux() ? "linux" : "windows");

/** Screens that are about the computer one sits at, whatever is chosen. */
const OWN: Record<string, string> = { "/settings": "Ustawienia", "/remote": "Zdalnie i telefon", "/glos": "Głos i gesty", "/whats-new": "Co nowego", "/onboarding": "Pierwsze kroki" };
const NAMES: Record<string, string> = {
  "/": "Start", "/rozmowa": "Rozmowy", "/makiety": "Makiety", "/bots": "Boty", "/pliki": "Pliki", "/browser": "Przeglądarka", "/workflow": "Workflow", "/przeglad": "Przegląd",
  "/automations": "Automatyzacje", "/skills": "Skille", "/accounts": "Konta i limity", "/serwery": "Serwery", "/docker": "Docker",
};
/** `Lock::owner_is_here` in the core: a Desk that ended while locked starts open, so nobody gets in from afar before its owner. */
const AFTER_CRASH = "Jeśli Desk skończył tam pracę przez awarię, gdy był zablokowany, dostęp wróci dopiero, gdy ktoś go tam odblokuje albo otworzy „Zdalnie i telefon”.";
const usePath = () => useRouterState({ select: (s) => s.location.pathname });

/** What one can do on another computer in this version. */
export const PEER_SCREEN = "/sessions";
const PEER_TALKS = "/rozmowa";

// ---------------------------------------------------------------- over every screen ----

/** Always over the screen while another computer works for this one, and on that one while somebody works on it. Both can be true. */
export function PeerStrip({ locked }: { locked: boolean }) {
  return locked ? null : <><OnStrip /><UsedStrip /></>;
}

function OnStrip() {
  const tr = useTr();
  const { lang } = usePrefs();
  const path = usePath();
  const { talks, ...sessions } = usePeers();
  const inTalks = path === PEER_TALKS;
  const { on, link, choose } = inTalks ? talks : sessions;
  const state = usePeerState(link);
  const [why, setWhy] = useState(false);
  // Rozmowy of this computer, and Sesje are elsewhere: said, because the next screen shows another computer.
  if (inTalks && !on && sessions.on) return (
    <div className="pk-strip" role="status"><Icon os={hereOs()} /><b>{`${tr("Rozmowy")}: ${tr(HERE())}`}</b><span className="pk-more">{fill(tr("Sesje masz otwarte na {name}."), { name: sessions.on.name })}</span></div>
  );
  if (!on) return null;
  const name = on.name;
  // On the screens that name both, the way back is for both.
  const both = !!OWN[path] && talks.on?.id === on.id;
  const back = <button type="button" className="btn-ghost btn-sm" onClick={() => { choose(null); if (both) talks.choose(null); }}>{backHere(tr)}</button>;
  const strip = (icon: ReactNode, title: string, more: string, bad = false, extra?: ReactNode) => (
    <div className="pk-strip" data-tone={bad ? "bad" : undefined} role={bad ? "alert" : "status"}>{icon}<b>{title}</b><span className="pk-more">{more}</span>{extra}{back}</div>
  );
  if (OWN[path]) {
    return strip(<Icon os={hereOs()} />, path === "/settings" ? tr(isMac() ? "Ustawienia dotyczą tego Maca" : "Ustawienia dotyczą tego komputera") : `${tr(OWN[path])}: ${tr(HERE())}`,
      fill(tr(both ? "Sesje i Rozmowy masz otwarte na {name}." : "Sesje masz otwarte na {name}."), { name }));
  }
  const works = fill(tr("Pracujesz na: {name}"), { name });
  const retry = <button type="button" className="btn-ghost btn-sm" onClick={() => link?.retry()}>{tr("Połącz teraz")}</button>;
  // From here it looks the same as a computer that is off.
  const ask = <button type="button" className="btn-ghost btn-sm" aria-expanded={why} onClick={() => setWhy(!why)}>{tr("Nie wraca?")}</button>;
  switch (state.link) {
    case "lost": return strip(<Icon os={on.os} off />, fill(tr("Brak połączenia z {name}"), { name }),
      why ? tr(AFTER_CRASH) : fill(tr("Widzisz stan z {time}. Jeśli Desk tam działa, praca idzie dalej. Wysłanie i zgody wrócą z połączeniem. Łączę ponownie."), { time: whenText(state.lostAt ?? Date.now(), tr, lang) }), true, <>{ask}{retry}</>);
    case "off": return strip(<Icon os={on.os} off />, fill(tr("{name} nie odpowiada"), { name }), on.lastSeen ? fill(tr("Ostatnio widziany {time}"), { time: whenText(on.lastSeen * 1000, tr, lang) }) : "", true);
    case "gone": return strip(<Icon os={on.os} off />, fill(tr("{name} odłączył ten komputer"), { name }), "", true);
    case "locked": return strip(<Icon os={on.os} />, fill(tr("Desk na {name} jest zablokowany"), { name }), tr("Praca tam idzie dalej"));
    case "old": return strip(<Icon os={on.os} />, fill(tr("{name} ma starszego Deska"), { name }), tr("Praca z tego komputera ruszy po aktualizacji"));
    case "newer": return strip(<Icon os={on.os} />, fill(tr("{name} ma nowszego Deska"), { name }), tr("Praca z tego komputera ruszy po aktualizacji"));
    case "connecting": return strip(<Icon os={on.os} />, works, tr("Łączę"));
    default: {
      const { route } = state;
      const how = [OS_NAMES[on.os], route && tr(ROUTES[route.kind]), route && seconds(route.latencyMs)].filter(Boolean).join(" · ");
      return strip(<Icon os={on.os} />, works, state.back ? backText(state.back, tr)
        : state.slow ? fill(tr("Słabe łącze, {time}. Odpowiedzi widać z opóźnieniem, agenci pracują normalnie."), { time: seconds(route!.latencyMs) }) : how);
    }
  }
}

/** The computers of the owner that are paired with this one, not the phones. */
const useComputersHere = (): RemoteDevice[] => useDevicesHere().filter((d) => d.kind === "computer");

function UsedStrip() {
  const tr = useTr();
  const navigate = useNavigate();
  const looking = useSyncExternalStore(lookers.subscribe, lookers.getSnapshot);
  const now = useComputersHere().filter((d) => d.route && (looking.has(d.nodeId) || !isTauriRuntime()));
  if (!now.length) return null;
  return (
    <div className="pk-strip is-used" role="status"><Laptop size={16} aria-hidden="true" />
      <b>{fill(tr("{name} pracuje na tym komputerze"), { name: now.map((d) => d.name).join(", ") })}</b>
      <span className="pk-more">{tr("Możesz pracować tu równocześnie.")}</span>
      <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: "/remote" }).then(() => requestAnimationFrame(() => document.getElementById("twoje-komputery")?.scrollIntoView({ block: "end" })))}>{tr("Dostęp")}</button>
    </div>
  );
}

export function State({ icon, title, children, acts }: { icon: ReactNode; title: string; children?: ReactNode; acts: ReactNode }) {
  return <div className="scr stage-bg" style={{ display: "flex", flexDirection: "column" }}><div className="pk-full"><section className="pk-state">{icon}<h2>{title}</h2>{children}<div className="pk-acts">{acts}</div></section></div></div>;
}

/** Back to the Rozmowy of this computer, from whatever stands in the way of the other one. */
export function TalkHere({ primary = false }: { primary?: boolean }) {
  const tr = useTr();
  const { choose } = usePeers().talks;
  return <button type="button" className={primary ? "btn-primary" : "btn-ghost"} onClick={() => choose(null)}>{tr(isMac() ? "Rozmawiaj na tym Macu" : "Rozmawiaj na tym komputerze")}</button>;
}

/** What stands in the place of a screen that the other computer cannot show. Nothing of this one is put there instead. */
export function PeerScreen({ children, sessions, talks, version }: { children: ReactNode; sessions: (on: PeerComputer, link: PeerLink) => ReactNode; talks: (on: PeerComputer, link: PeerLink) => ReactNode; version: string }) {
  const tr = useTr();
  const path = usePath();
  const navigate = useNavigate();
  const peers = usePeers();
  const { forget, setPairing } = peers;
  const inTalks = path === PEER_TALKS;
  const { on, link, choose } = inTalks ? peers.talks : peers;
  const state = usePeerState(link);
  if (!on || !link || OWN[path]) return <>{children}</>;
  const name = on.name;
  const here = inTalks ? <TalkHere /> : <button type="button" className="btn-ghost" onClick={() => choose(null)}>{backHere(tr)}</button>;
  const again = (text: string) => <button type="button" className="btn-primary" onClick={() => link.retry()}><RefreshCw size={14} aria-hidden="true" /> {tr(text)}</button>;
  const off = <MonitorOff size={28} aria-hidden="true" />;
  const there = <Monitor size={28} aria-hidden="true" />;
  switch (state.link) {
    case "off": return (
      <State icon={off} title={fill(tr("{name} nie odpowiada"), { name })} acts={<>{again("Spróbuj ponownie")}{here}</>}>
        <p>{tr("Komputer jest wyłączony, uśpiony albo nie ma na nim włączonego Deska. Połączę się sam, gdy wróci.")}</p>
        <ul>
          <li><b>{tr("Komputer")}</b><span>{tr("Włącz go albo wybudź. Desk nie zrobi tego jeszcze z daleka.")}</span></li>
          <li><b>Desk</b><span>{tr("Musi być uruchomiony i odblokowany. Sam system może być zablokowany.")}</span></li>
          <li><b>{tr("Zdalny dostęp")}</b><span>{tr(AFTER_CRASH)}</span></li>
          <li><b>{tr("Rozmowy")}</b><span>{fill(tr("Są zapisane na {name}. Praca przerwana wyłączeniem nie rusza sama."), { name })}</span></li>
        </ul>
      </State>
    );
    case "locked": return (
      <State icon={there} title={fill(tr("Desk na {name} jest zablokowany"), { name })} acts={<>{again("Sprawdź ponownie")}{here}</>}>
        <p>{fill(tr("Odblokuj Deska na {name}. Agenci pracują tam dalej, a ja połączę się sam."), { name })}</p>
      </State>
    );
    case "gone": return (
      <State icon={off} title={fill(tr("{name} odłączył ten komputer"), { name })} acts={<><button type="button" className="btn-primary" onClick={() => void forget(on.id).then(() => setPairing(true))}>{tr("Połącz jeszcze raz")}</button>{here}</>}>
        <p>{tr("Dostęp zabrano na tamtym komputerze. Rozpoczęta praca idzie tam dalej. Ponowne połączenie wymaga nowego kodu i zgody.")}</p>
      </State>
    );
    case "old": case "newer": {
      const older = state.link === "old";
      return (
        <State icon={there} title={fill(tr(older ? "Zaktualizuj Deska na {name}" : "Zaktualizuj Deska na tym komputerze"), { name })}
          acts={<>{older ? again("Sprawdź ponownie") : <button type="button" className="btn-primary" onClick={() => void navigate({ to: "/settings", search: { tab: "updates" } as never })}>{tr("Otwórz aktualizacje")}</button>}{here}</>}>
          <p>{tr("Oba komputery potrzebują wersji Deska, które się rozumieją.")}</p>
          <dl className="pk-facts"><dt>{tr(HERE())}</dt><dd>{version}</dd><dt>{name}</dt><dd>{on.version || tr("starszy, bez tej funkcji")}</dd></dl>
          <p>{older ? fill(tr("Na {name} otwórz Ustawienia, Aktualizacje. Agenci pracują tam bez zmian, a parowanie zostaje."), { name }) : tr("Parowanie zostaje.")}</p>
        </State>
      );
    }
  }
  const toSessions = (look: string) => <button type="button" className={look} onClick={() => void navigate({ to: PEER_SCREEN })}>{tr("Wróć do Sesji")}</button>;
  if (inTalks && link.can("talks") === false) return (
    <State icon={there} title={fill(tr("Zaktualizuj Deska na {name}"), { name })} acts={<><TalkHere primary />{toSessions("btn-ghost")}</>}>
      <p>{fill(tr("Rozmowy z tego komputera wymagają na {name} nowszej wersji Deska. Sesje działają jak dotąd."), { name })}</p>
      <dl className="pk-facts"><dt>{tr(HERE())}</dt><dd>{version}</dd><dt>{name}</dt><dd>{on.version ?? ""}</dd></dl>
      <p>{fill(tr("Na {name} otwórz Ustawienia, Aktualizacje. Agenci pracują tam bez zmian, a parowanie zostaje."), { name })}</p>
    </State>
  );
  if (path !== PEER_SCREEN && !inTalks) return (
    <State icon={there} title={fill(tr("{screen}: jeszcze nie z {name}"), { screen: tr(NAMES[path] ?? "Ten ekran"), name })} acts={<>{toSessions("btn-primary")}{here}</>}>
      <p>{tr("Tego ekranu nie da się jeszcze zobaczyć z drugiego komputera. Nie pokazuję tu danych z tego komputera, żeby nic się nie pomyliło.")}</p>
    </State>
  );
  if (!state.board) return <State icon={there} title={fill(tr("Łączę z {name}"), { name })} acts={here} />;
  return <>{(inTalks ? talks : sessions)(on, link)}</>;
}

/** The panel on the right needs the files of that computer: it stays in its place and says so. */
export function ClosedPanel({ only }: { only: string }) {
  const tr = useTr();
  return (
    <div className="fp-closed" data-tips="left">
      {([["Pliki", Folder], ["Strona", Globe], ["Pamięć", BookOpen], ["Notatka", NotebookPen], ["Git", GitBranch]] as const).map(([label, Mark]) => (
        <button key={label} type="button" className="fp-rk" disabled title={only}><Mark size={16} aria-hidden="true" /><span>{tr(label)}</span></button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- the first row of the tree ----

/** With one computer it is not used at all: the row of today stays. `talks`: over the list of Rozmowy, which has a choice of its own and no tree to fold. */
export function HostHead({ count, open = true, toggle, talks = false }: { count: number; open?: boolean; toggle?: (e: unknown) => void; talks?: boolean }) {
  const tr = useTr();
  const navigate = useNavigate();
  const peers = usePeers();
  const { computers, news } = peers;
  const { on, choose } = talks ? peers.talks : peers;
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!(e.target instanceof Element && e.target.closest(".pk-head"))) setMenu(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setMenu(false); } };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", close); window.removeEventListener("keydown", key, true); };
  }, [menu]);
  const asks = (id: string) => news.get(id)?.rows.filter((n) => n.part === "waiting").length ?? 0;
  const waiting = computers.find((c) => c.id !== on?.id && asks(c.id));
  const says = waiting && `${waiting.name}: ${waitsText(asks(waiting.id), tr)}`;
  const pick = (id: string | null) => { setMenu(false); if (id !== (on?.id ?? null)) choose(id); };
  const note = (c: PeerComputer) => {
    const now = news.get(c.id);
    return now?.on === false ? tr("Nie odpowiada") : [OS_NAMES[c.os], now?.working ? worksText(now.working, tr) : ""].filter(Boolean).join(" · ");
  };
  const fold = tr(open ? "Zwiń drzewo" : "Rozwiń drzewo");
  return (
    <div className="pk-head">
      <button type="button" className="se-host" aria-haspopup="menu" aria-expanded={menu} title={tr(talks ? "Wybierz komputer dla Rozmów" : "Wybierz komputer, na którym pracujesz")} onClick={() => setMenu(!menu)}>
        <Icon os={on?.os ?? hereOs()} size={14} /><span>{on?.name ?? tr(HERE())}</span><span className="muted cut grow">{on ? OS_NAMES[on.os] : ""}</span>
        {says && <span className="dot is-ask" role="img" aria-label={says} title={says} />}
        <span className="badge mono">{count}</span><ChevronsUpDown size={14} aria-hidden="true" />
      </button>
      {toggle && <button type="button" className="icon-btn" aria-expanded={open} aria-label={fold} title={fold} onClick={toggle}><ChevronDown size={14} aria-hidden="true" style={{ rotate: open ? "none" : "-90deg" }} /></button>}
      {menu && (
        <div className="menu" role="menu" aria-label={tr("Komputer")}>
          <Pick os={hereOs()} name={tr(HERE())} note={tr("praca na tym komputerze")} on={!on} pick={() => pick(null)} />
          {computers.map((c) => <Pick key={c.id} os={c.os} off={news.get(c.id)?.on === false} name={c.name} note={note(c)} waits={asks(c.id) ? waitsText(asks(c.id), tr) : ""} on={on?.id === c.id} pick={() => pick(c.id)} />)}
          <div className="sep" />
          <button type="button" role="menuitem" onClick={() => { setMenu(false); void navigate({ to: "/remote" }); }}><span className="row" style={{ gap: 8 }}><Settings2 size={16} aria-hidden="true" />{tr("Twoje komputery")}</span></button>
        </div>
      )}
    </div>
  );
}

function Pick({ os, off, name, note, waits, on, pick }: { os: PeerComputer["os"]; off?: boolean; name: string; note: string; waits?: string; on: boolean; pick: () => void }) {
  return (
    <button type="button" className="pk-pick" role="menuitemradio" aria-checked={on} onClick={pick}>
      <Icon os={os} off={off} />
      <span className="pk-two"><span>{name}</span><span>{note}{waits && <b className="pk-waits"> · {waits}</b>}</span></span>
    </button>
  );
}

// ---------------------------------------------------------------- pairing ----

const RIGHTS: [keyof PeerRights, string][] = [["sessions", "Sesje i czat"], ["approvals", "Odpowiadanie na zgody"], ["files", "Załączniki i obrazki z rozmów"]];
function RightSwitches({ value, onChange, disabled }: { value: PeerRights; onChange: (next: PeerRights) => void; disabled?: boolean }) {
  const tr = useTr();
  return (
    <div className="pk-rights">
      {RIGHTS.map(([key, name]) => (
        <label key={key}><button type="button" className="switch" role="switch" disabled={disabled} aria-checked={value[key]} aria-label={tr(name)} onClick={() => onChange({ ...value, [key]: !value[key] })} /><span>{tr(name)}</span></label>
      ))}
    </div>
  );
}
function Never() {
  return <p className="pk-never">{useTr()("Hasła, tokeny i pliki logowania zostają na swoim komputerze. Agenci używają kont, które są zalogowane tam, gdzie pracują.")}</p>;
}

/** Why a code did not work, so that the person knows what to do. */
const CODE_FAULTS: Record<string, string> = {
  token: "Ten kod jest zużyty albo wygasł. Pokaż nowy na drugim komputerze.",
  phoneCode: "To jest kod dla telefonu. Na drugim komputerze otwórz „Twoje komputery” i kliknij „Pokaż kod”.",
  old: "Desk na drugim komputerze jest za stary. Zaktualizuj go i pokaż nowy kod.",
  code: "To nie jest kod z Deska. Skopiuj go jeszcze raz.",
  offline: "Nie mogę połączyć się z drugim komputerem. Sprawdź, czy Desk jest na nim włączony i ma internet.",
};

/** The dialogs of pairing, on both sides. They stand over every screen. */
export function PeerDialogs({ locked }: { locked: boolean }) {
  const { pairing, setPairing } = usePeers();
  const sample = isTauriRuntime() ? null : fixtureDialog();
  if (locked) return null;
  return <><LinkQuestion sample={sample?.ask} />{(pairing || sample?.pair) && <PairDialog sample={sample?.pair} onClose={() => setPairing(false)} />}</>;
}

function PairDialog({ onClose, sample }: { onClose: () => void; sample?: { step: "code" | "match" | "done"; shown?: PeerShown } }) {
  const tr = useTr();
  const { choose, refresh } = usePeers();
  const [code, setCode] = useState("");
  const [shown, setShown] = useState<PeerShown | null>(sample?.shown ?? null);
  const [done, setDone] = useState(sample?.step === "done");
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState("");
  const say = (e: unknown) => { const { code: why, message } = faultOf(e); setFault(tr(CODE_FAULTS[why] ?? "") || message); };

  // The other person needs time to compare the signs.
  useEffect(() => {
    if (!shown || done || sample) return;
    let over = false;
    void (async () => {
      while (!over) {
        const say = await peersApi.pairWait().catch((e) => ({ fault: faultOf(e) }));
        if (over) return;
        if (say === "allowed") { await refresh(); setDone(true); return; }
        if (say === "waiting") continue;
        setShown(null);
        setFault(tr(say === "refused" ? "Na drugim komputerze odrzucono połączenie." : "Pytanie na drugim komputerze już zniknęło. Pokaż nowy kod."));
        return;
      }
    })();
    return () => { over = true; };
  }, [shown, done, sample, refresh, tr]);

  const close = () => { if (!done && !sample) void peersApi.pairStop().catch(() => {}); onClose(); };
  const connect = async () => {
    setBusy(true);
    setFault("");
    try { setShown(await peersApi.pair(code.trim())); } catch (e) { say(e); } finally { setBusy(false); }
  };
  if (done && shown) return (
    <Dialog label={tr("Połączono")} onClose={close} className="pk-dialog">
      <h2>{fill(tr("Połączono z „{name}”"), { name: shown.name })}</h2>
      <dl className="pk-facts"><dt>{tr("System")}</dt><dd>{OS_NAMES[shown.os]}</dd></dl>
      <p>{fill(tr("Komputer wybierasz na górze Sesji i Rozmów, tam gdzie dziś jest „{here}”."), { here: tr(HERE()) })}</p>
      <div className="pk-acts">
        <button type="button" className="btn-primary" onClick={() => { choose(shown.id); window.location.hash = "#/sessions"; onClose(); }}>{fill(tr("Przejdź na {name}"), { name: shown.name })}</button>
        <button type="button" className="btn-ghost" onClick={onClose}>{tr(isMac() ? "Zostań na tym Macu" : "Zostań na tym komputerze")}</button>
      </div>
    </Dialog>
  );
  if (shown) return (
    <Dialog label={tr("Potwierdź na drugim komputerze")} onClose={close} className="pk-dialog">
      <h2>{fill(tr("Potwierdź na „{name}”"), { name: shown.name })}</h2>
      <p>{tr("Na tamtym ekranie jest pytanie o połączenie. Zezwól, jeśli widać na nim te same znaki.")}</p>
      <span className="pk-code">{shown.signs}</span>
      <p className="row" style={{ gap: 8 }} role="status"><span className="dot is-work" aria-hidden="true" />{tr("Czekam na odpowiedź")}</p>
      <div className="pk-acts"><button type="button" className="btn-ghost" onClick={close}>{tr("Anuluj")}</button></div>
    </Dialog>
  );
  return (
    <Dialog label={tr("Połącz komputer")} onClose={close} className="pk-dialog">
      <h2>{tr("Połącz komputer")}</h2>
      <ol className="pk-steps">
        <li><span>{tr("Na drugim komputerze otwórz w Desku „Zdalnie i telefon”, a na dole „Twoje komputery”.")}</span></li>
        <li><span>{tr("Kliknij „Pokaż kod” i skopiuj go. Kod działa 5 minut i tylko raz.")}</span></li>
        <li><span>{tr("Wklej go tutaj.")}</span></li>
      </ol>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <label className="lbl">{tr("Kod z drugiego komputera")}<input className="field mono" autoFocus value={code} onChange={(e) => { setCode(e.target.value); setFault(""); }} placeholder="desk://pair/…" spellCheck={false} autoCorrect="off" autoCapitalize="none" autoComplete="off" /></label>
        {fault && <p className="t-rose" role="alert">{fault}</p>}
        <div className="pk-acts">
          <button type="submit" className="btn-primary" disabled={busy || !code.trim().startsWith("desk://pair/")}>{tr(busy ? "Łączę" : "Połącz")}</button>
          <button type="button" className="btn-ghost" onClick={close}>{tr("Anuluj")}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** On the computer with the agents: nobody works with it before the person here says yes. */
function LinkQuestion({ sample }: { sample?: PeerLinkAsk }) {
  const tr = useTr();
  const toast = useToast();
  const [ask, setAsk] = useState<PeerLinkAsk | null>(sample ?? null);
  const [rights, setRights] = useState<PeerRights>({ sessions: true, approvals: true, files: true });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let gone = false;
    const look = () => void peersApi.asked().then((now) => { if (!gone) setAsk(now); }).catch(() => {});
    const off = listen("remote://link", look, { target: "main" });
    off.catch(() => {});
    look();
    return () => { gone = true; void off.then((fn) => fn()).catch(() => {}); };
  }, []);
  // Too late to answer: the other side gave up as well.
  useEffect(() => {
    if (!ask || sample) return;
    const timer = setTimeout(() => setAsk(null), Math.max(0, ask.until * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [ask, sample]);
  if (!ask) return null;
  const answer = (allow: boolean) => {
    setAsk(null);
    if (isTauriRuntime()) void peersApi.answer(ask.id, allow ? rights : null).then((done) => { if (!done) toast(tr("To pytanie jest już nieaktualne.")); }).catch((e) => toast(faultOf(e).message));
  };
  return (
    <Dialog label={tr("Prośba o połączenie")} onClose={() => answer(false)} className="pk-dialog" modal>
      <h2>{fill(tr("Połączyć ten komputer z „{name}”?"), { name: ask.name })}</h2>
      <p>{tr("Agenci zlecani z tamtego komputera mogą tu uruchamiać polecenia, więc łącz tylko swój komputer. Porównaj znaki na obu ekranach.")}</p>
      <span className="pk-code">{ask.signs}</span>
      <h3 className="section">{tr("Co wolno z tamtego komputera")}</h3>
      <RightSwitches value={rights} onChange={setRights} />
      <Never />
      <div className="pk-acts"><button type="button" className="btn-primary" onClick={() => answer(true)}>{tr("Zezwól")}</button><button type="button" className="btn-ghost" onClick={() => answer(false)}>{tr("Odrzuć")}</button></div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- „Zdalnie i telefon” ----

const noteOf = (c: PeerComputer, { news }: Pick<Peers, "news">, tr: (t: string) => string, lang: string) => {
  const now = news.get(c.id);
  if (now?.on === false) return c.lastSeen ? fill(tr("Nie odpowiada, ostatnio widziany {time}"), { time: whenText(c.lastSeen * 1000, tr, lang) }) : tr("Nie odpowiada");
  return [OS_NAMES[c.os], c.version && `Desk ${c.version}`, now?.working ? worksText(now.working, tr) : ""].filter(Boolean).join(" · ");
};

/** At the very end of „Zdalnie i telefon”: nothing that was there moves. */
export function PeerSection() {
  const tr = useTr();
  const { lang } = usePrefs();
  const toast = useToast();
  const navigate = useNavigate();
  const { locked } = useDesk();
  const peers = usePeers();
  const { computers, choose, forget, setPairing } = peers;
  const devices = useComputersHere();
  const qc = useQueryClient();
  const [asked, ask] = useState("");
  const [code, setCode] = useState<{ payload: string; expiresAt: number } | null>(null);
  const [spent, setSpent] = useState(false);
  const [now, setNow] = useState(() => Date.now() / 1000);
  // It works once, also when the other computer goes away before its question gets here.
  useEffect(() => {
    if (!isTauriRuntime() || !code) return;
    const off = listen("remote://link-code", () => { setCode(null); setSpent(true); }, { target: "main" });
    off.catch(() => {});
    return () => void off.then((fn) => fn()).catch(() => {});
  }, [code]);
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [code]);
  const left = code ? Math.max(0, Math.floor(code.expiresAt - now)) : 0;
  const show = () => {
    if (code && left) return setCode(null);
    void (isTauriRuntime() ? peersApi.code() : Promise.resolve(fixtureCode())).then((next) => { setCode(next); setSpent(false); setNow(Date.now() / 1000); }).catch((e) => toast(faultOf(e).message));
  };
  const change = (id: string, rights: PeerRights) => void remoteNative.rights(id, { screen: false, power: false, unlock: false, ...rights }).then(() => qc.invalidateQueries({ queryKey: ["remote-devices"] })).catch((e) => toast(String(e)));
  const count = computers.length + devices.length;
  return (
    <section className="surface card stack" id="twoje-komputery" style={{ gap: 12 }}>
      <div className="between wrap"><h2 className="subheading">{tr("Twoje komputery")}</h2>{count > 0 && <span className="badge mono">{count}</span>}</div>
      <p className="muted caption">{tr("Klikasz tutaj, a agenci i testy pracują na drugim komputerze z Deskiem. Po rozłączeniu praca idzie tam dalej, dopóki Desk tam działa.")}</p>
      {count > 0 && (
        <div className="pk-list">
          {computers.map((c) => (
            <div className="pk-item" key={c.id}>
              <Icon os={c.os} off={peers.news.get(c.id)?.on === false} size={18} />
              <span className="pk-two"><span className="ui-strong">{c.name}</span><span>{noteOf(c, peers, tr, lang)}</span></span>
              <button type="button" className="btn-ghost btn-sm" onClick={() => { choose(c.id); void navigate({ to: PEER_SCREEN }); }}>{tr("Pracuj na nim")}</button>
              <button type="button" className="btn-ghost btn-sm" onClick={() => ask(c.id)}>{tr("Odłącz")}</button>
              {asked === c.id && <AskFirst label={tr("Odłącz")} question={fill(tr("Odłączyć „{name}”? Jeśli Desk tam działa, praca idzie dalej. Ponowne połączenie wymaga nowego kodu."), { name: c.name })} yes={tr("Tak, odłącz")} onNo={() => ask("")} onYes={() => { ask(""); void forget(c.id).catch((e) => toast(faultOf(e).message)); }} />}
            </div>
          ))}
          {devices.map((d) => {
            const { sessions, approvals, files } = rightsOf(d);
            return (
              <div className="pk-item" key={d.nodeId}>
                <Laptop size={18} aria-hidden="true" />
                <span className="pk-two"><span className="ui-strong">{d.name}</span><span>{[tr("Może pracować na tym komputerze"), d.route ? `${tr("połączony teraz")}, ${tr(ROUTES[d.route.kind])}` : fill(tr("ostatnio {time}"), { time: whenText(d.lastSeen * 1000, tr, lang) })].join(" · ")}</span></span>
                <button type="button" className="btn-ghost btn-sm" onClick={() => ask(d.nodeId)}>{tr("Odłącz")}</button>
                {d.route && sessions && <span className="pk-hears">{tr("Dostaje też powiadomienia z fragmentami rozmów.")}</span>}
                <RightSwitches value={{ sessions, approvals, files }} disabled={locked} onChange={(next) => change(d.nodeId, next)} />
                {asked === d.nodeId && <AskFirst label={tr("Odłącz")} question={fill(tr("Odłączyć „{name}”? Od razu straci dostęp. Rozpoczęta praca na tym komputerze idzie dalej."), { name: d.name })} yes={tr("Tak, odłącz")} onNo={() => ask("")} onYes={() => { ask(""); void api.remoteRevoke(d.nodeId).then(() => qc.invalidateQueries({ queryKey: ["remote-devices"] })).catch((e) => toast(String(e))); }} />}
              </div>
            );
          })}
        </div>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className="btn-primary btn-sm" onClick={() => setPairing(true)}>{tr("Połącz komputer")}</button>
        <button type="button" className="btn-ghost btn-sm" aria-expanded={left > 0} onClick={show}>{tr(spent || (code && !left) ? "Pokaż nowy kod" : "Pokaż kod")}</button>
        <span className="muted caption">{tr("„Pokaż kod” klikasz na tym komputerze, który ma pracować.")}</span>
      </div>
      {(spent || (code && !left)) && <span className="muted caption" role="status">{tr(spent ? "Ten kod został już użyty. Następne połączenie wymaga nowego." : "Kod wygasł.")}</span>}
      {code && left > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <input className="field mono grow" readOnly aria-label={tr("Kod do wklejenia")} value={code.payload} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn-ghost btn-sm" onClick={() => void copyText(code.payload).then(() => toast(tr("Skopiowano"))).catch((e) => toast(String(e)))}>{tr("Kopiuj")}</button>
          </div>
          <span className="muted caption">{fill(tr("Wygasa za {time}. Nie wysyłaj go nikomu: kto go wklei, poprosi o dostęp do tego komputera."), { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` })}</span>
        </div>
      )}
      <Never />
    </section>
  );
}
