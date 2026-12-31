import { PEER_SKILLS, type ChatEvent, type Notice, type PeerAsk, type PeerBoard, type PeerComputer, type PeerFault, type PeerInfo, type PeerLinkAsk, type PeerRoute, type PeerTalk, type RemoteDevice } from "@desk2/protocol";
import { chatReducer, emptyChat, type ChatState } from "@/lib/chatModel";
import { tileChatId } from "@/lib/tileChat";
import type { PeerAbout, PeerShown, PeerTransport } from "./peerApi";

// Sample data of the browser preview: another computer that is not there. `#/sessions?peer=on` picks its state:
// mac, on, notalks (a Desk from before Rozmowy), starting, slow, lost, back, off, old, locked, gone, ask, brake, terminal; `peer=pc`: this is the one that is worked on; `both`: that and `on`.
// `talks=pc`: Rozmowy are on that computer too; without it they are of this one.
// `peerdlg=code|match|done|ask` opens a dialog of pairing.

const read = (key: string) => (typeof window === "undefined" ? null : new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(key));
/** The code of the preview. */
export const fixtureCode = () => ({ payload: "desk://pair/eyJ2IjoxLCJub2RlIjoiN2YzYTFj", expiresAt: Math.floor(Date.now() / 1000) + 298 });
export const fixtureState = () => read("peer");

const PC: PeerComputer = { id: "pc", name: "PC w domu", os: "windows", version: "2.0.21", lastSeen: Math.floor(Date.now() / 1000) - 60 };
const LAPTOP: PeerComputer = { id: "laptop", name: "Laptop Ani", os: "windows", version: "2.0.21", lastSeen: Math.floor(Date.now() / 1000) - 16 * 3600 };
const C = "C:\\Projekty\\";
const SHOP = "sklep-online-claude-1";

const change = { path: "src/koszyk/Koszyk.tsx", kind: "update" as const, added: 3, removed: 1, hunks: [{ old: 24, new: 24, lines: [" export function Koszyk({ pozycje }: Props) {", "-  return <Tabela pozycje={pozycje} />;", "+  const waski = useWaskiEkran();", "+  if (waski) return <Lista pozycje={pozycje} />;", "+  return <Tabela pozycje={pozycje} />;", " }"] }] };
type Said = Record<string, unknown> & { type: string };
const WORK: Said[] = [
  { type: "turn_start" }, { type: "text_delta", text: "Sprawdzam, jak koszyk układa pozycje na wąskim ekranie." },
  { type: "tool_call", id: "r1", name: "Read", input: JSON.stringify({ file_path: "src/koszyk/Koszyk.tsx" }) }, { type: "tool_result", id: "r1", ok: true, output: "export function Koszyk() {}" },
  { type: "tool_call", id: "e1", name: "Edit", input: JSON.stringify({ file_path: change.path }) }, { type: "tool_result", id: "e1", ok: true, output: "", changes: [change] },
];
const TESTS: Said[] = [...WORK, { type: "text_delta", text: "Na wąskim ekranie koszyk jest teraz listą. Uruchamiam testy." }, { type: "tool_call", id: "b1", name: "Bash", input: JSON.stringify({ command: "pnpm vitest run src/koszyk" }) }];
const DONE: Said[] = [...TESTS, { type: "tool_result", id: "b1", ok: true, output: "Tests  14 passed (14)", ms: 21400 }, { type: "text_delta", text: "Gotowe. Ceny się mieszczą, 14 testów przeszło." }, { type: "turn_end", sessionId: "demo", interrupted: false }];
const ASK: Said = { type: "permission_request", id: "z1", tool: "Bash", summary: JSON.stringify({ command: "pnpm test:e2e koszyk" }), cwd: `${C}sklep-online`, alwaysRule: "Bash(pnpm test:e2e:*)" };
const BRAKE: Said = { type: "permission_request", id: "z2", tool: "Bash", summary: JSON.stringify({ command: "git push origin koszyk-telefon" }), cwd: `${C}sklep-online`, brake: [{ kind: "publish", what: "git push", target: "adam/sklep-online (koszyk-telefon)" }] };

function chatOf(events: Said[]): ChatState {
  const at = Date.now() - 60_000;
  let chat = chatReducer(emptyChat(), { type: "user_send", id: "u1", text: "Koszyk na telefonie ucina ceny. Popraw to i uruchom testy.", attachments: [], at });
  events.forEach((event, i) => { chat = chatReducer(chat, { type: "event", event: { chatId: tileChatId(SHOP), ...event } as unknown as ChatEvent, at: at + i * 1000 }); });
  return chat;
}

function boardOf(state: string): PeerBoard {
  if (state === "starting") return { ...boardOf("on"), rev: "b-starting", restoring: true, projects: [], sessions: [], states: [], chats: [] };
  const now = Math.floor(Date.now() / 1000);
  const waits = state === "ask" || state === "brake" || state === "lost";
  const first = waits ? "waiting" : state === "back" ? "idle" : "working";
  const project = (name: string) => ({ path: C + name, name, lastActiveMs: Date.now(), isGit: true, worktreeOf: null, claudeSessions: 2 });
  const session = (slug: string, name: string, agent: string) => ({ slug, path: C + name, agent, instance: 1 });
  const look = (modelLabel: string, brandAvatar: string, more = {}) => ({ brandAvatar, modelLabel, ...more });
  const stood = { event: "", message: null, sessionId: null };
  return {
    rev: `b-${state}`, home: "C:\\Users\\Adam", owner: "Adam", projects: [project("sklep-online"), project("magazyn-api"), project("strona-firmowa")],
    sessions: [session(SHOP, "sklep-online", "claude"), session("sklep-online-codex-1", "sklep-online", "codex"), session("magazyn-api-claude-1", "magazyn-api", "claude")], hidden: [],
    states: [{ slug: SHOP, state: first as "idle", ts: now - 40, ...stood }, { slug: "sklep-online-codex-1", state: state === "back" ? "waiting" : "working", ts: now - 380, ...stood }, { slug: "magazyn-api-claude-1", state: "idle", ts: now - 1500, ...stood }],
    branches: [[`${C}sklep-online`, "koszyk-telefon"], [`${C}magazyn-api`, "main"]], dirty: [], missing: [],
    layout: { titles: { [SHOP]: "Koszyk na telefonie", "sklep-online-codex-1": "Testy płatności", "magazyn-api-claude-1": "Import stanów" }, permDefault: "ask" },
    agents: [{ id: "claude", name: "Claude Code", installed: true, command: "claude", acp: false, brake: "everywhere" }, { id: "codex", name: "Codex", installed: true, command: "codex", acp: false }],
    chats: [
      { slug: SHOP, view: state === "terminal" ? "term" : "chat", look: look("Opus", "claude", { busy: first !== "idle", waiting: waits }), ...(waits && { asks: { id: "z1", tool: "Bash", summary: String((state === "brake" ? BRAKE : ASK).summary) } }) },
      { slug: "sklep-online-codex-1", view: "chat", look: look("Codex", "codex", state === "back" ? { waiting: true } : { busy: true }) }, { slug: "magazyn-api-claude-1", view: "chat", look: look("Sonnet", "claude") },
    ],
  };
}

const TALK = "talk:chat-faktury";
function talksOf(state: string): PeerTalk[] {
  const ago = (min: number) => Date.now() - min * 60_000;
  return [
    { slug: "talk:chat-oferta", title: "Oferta dla hotelu w Gdańsku", projectName: "", at: ago(3), agent: "claude", preview: "Poprawię stopkę i wyślę jeszcze raz.", byMe: false, status: "waiting", unread: true, now: "Chce wysłać plik oferta-hotel-gdansk-poprawiona.pdf" },
    { slug: TALK, title: "Faktury z grudnia", projectName: "", at: ago(12), agent: "claude", preview: "Zebrałem 14 faktur i policzyłem sumę.", byMe: false, status: state === "back" ? "" : "working", unread: false, now: "Czytam faktury-12.csv" },
    { slug: "talk:chat-regal", title: "Pomysły na regał", projectName: "strona-firmowa", at: ago(95), agent: "codex", preview: "Dodaj wersję w dębie", byMe: true, status: "", unread: true },
    { slug: "talk:chat-plan", title: "Bardzo długi tytuł rozmowy o planie dostaw na styczeń i luty", projectName: "", at: ago(26 * 60), agent: "agy", preview: "Plan jest gotowy.", byMe: false, status: "", unread: false },
    { slug: "talk:session:0b6c", title: "Porównanie cen drewna", projectName: "", at: ago(6 * 24 * 60), agent: "codex", status: "", unread: false },
  ];
}

const NOTICE = (): Notice => ({
  id: "n1", chat: SHOP, kind: "approval", name: "Koszyk na telefonie", project: `${C}sklep-online`, agent: "claude", child: false, at: Math.floor(Date.now() / 1000) - 60, text: "Chce uruchomić testy w przeglądarce.",
  command: "pnpm test:e2e koszyk", answers: [], request: "z1", via: "chat", cut: false, fresh: true, done: null, part: "waiting", card: true, muted: false,
});

const never = () => new Promise<never>(() => {});
const wrong = (code: string): PeerFault => ({ code, message: "" });

export function fixturePeers(): { computers: PeerComputer[]; on: string | null; talksOn: string | null; transport: PeerTransport } | null {
  const state = fixtureState();
  if (!state || state === "one" || state === "pc") return null;
  const route: PeerRoute = { kind: "lan", latencyMs: state === "slow" ? 1400 : 8 };
  const rights = { sessions: true, approvals: true, files: true, screen: false, power: false, unlock: false };
  const peer: PeerInfo = { protocol: 1, oldest: 1, can: PEER_SKILLS.filter((s) => s !== "talks" || state !== "notalks") };
  const about: PeerAbout = { name: PC.name, os: "windows", locked: state === "locked", version: "2.0.21", peer, rights, route };
  const chat = chatOf(state === "ask" || state === "lost" ? [...WORK, ASK] : state === "brake" ? [...WORK, BRAKE] : state === "back" ? DONE : TESTS);
  let asked = 0;
  let looks = 0;
  const told = new Set<string>();
  const ask = async (id: string, what: PeerAsk): Promise<{ data: unknown; route: PeerRoute | null }> => {
    const say = (data: unknown) => ({ data, route });
    if (id !== PC.id || state === "off") throw wrong("offline");
    switch (what.kind) {
      case "notices": return what.wait ? never() : say({ rev: "n", working: 2, rows: ["mac", "ask"].includes(state) ? [NOTICE()] : [], dots: [] });
      case "board":
        if (!what.wait) return say(state === "back" && looks < 3 ? { ...boardOf("on"), rev: "b-before" } : boardOf(state));
        // `lost` breaks after the first answer, `back` breaks and comes again.
        asked++;
        if (state === "lost" || (state === "back" && asked === 1)) { await new Promise((done) => setTimeout(done, 300)); throw wrong("offline"); }
        return never();
      case "talks": return what.after ? never() : say({ rev: "t", rows: talksOf(state), order: talksOf(state).map((r) => r.slug), cut: 0 });
      case "newTalk": return say({ slug: "talk:chat-nowa" });
      case "talk": return say({ slug: what.slug });
      case "chats": {
        const fresh = what.want.filter((w) => !told.has(w.slug + (w.after ?? "")));
        if (!fresh.length) return never();
        return say({ chats: fresh.map(({ slug }) => {
          told.add(`${slug}c1`);
          const talk = slug.startsWith("talk:");
          const own = slug === SHOP ? chat : slug === TALK ? chatOf(DONE) : emptyChat();
          const { turns, ...rest } = own;
          const meta = { id: tileChatId(slug), title: "Koszyk na telefonie", modelIdx: slug.includes("codex") ? 3 : 0, effort: 2, perm: "ask", cwd: `${C}sklep-online`, projectPath: talk ? null : `${C}sklep-online`, projectName: talk ? "" : "sklep-online", started: true, createdAt: 0, tile: talk ? null : slug, mirror: false };
          return { slug, rev: "c1", meta, chat: rest, turns: turns.map((turn, i) => ({ rev: `t${i}`, turn })), revs: turns.map((_, i) => `t${i}`), cut: false, queue: [] };
        }) });
      }
      case "catalog": return say({ catalog: null, agents: boardOf(state).agents, accounts: [] });
      default: return say({});
    }
  };
  return {
    computers: [state === "old" ? { ...PC, version: null } : PC, LAPTOP], on: state === "mac" ? null : PC.id, talksOn: read("talks") === "pc" ? PC.id : null,
    transport: {
      look: async () => {
        looks++;
        if (state === "off") throw wrong("offline");
        if (state === "old") throw wrong("old");
        if (state === "gone") throw wrong("unauthorized");
        if (state === "lost" && looks > 1) return never();
        if (state === "back") looks++;
        return about;
      },
      ask, sendFile: async (_, path) => path, hold: async () => true,
    },
  };
}

export const fixtureDevices = (): RemoteDevice[] => (!["pc", "both"].includes(fixtureState() ?? "") ? [] : [{
  name: "MacBook Adama", nodeId: "9b1c44f0aa", pairedAt: 0, lastSeen: Math.floor(Date.now() / 1000), kind: "computer", terminalAccess: true,
  rights: { sessions: true, approvals: true, files: true, screen: false, power: false, unlock: false }, route: { kind: "lan", latencyMs: 8 },
}]);

export function fixtureDialog(): { ask?: PeerLinkAsk; pair?: { step: "code" | "match" | "done"; shown?: PeerShown } } | null {
  const which = read("peerdlg");
  if (!which) return null;
  const shown: PeerShown = { id: "pc", name: PC.name, os: "windows", signs: "K7 4M QX" };
  if (which === "ask") return { ask: { id: "l1", name: "MacBook Adama", os: "macos", signs: shown.signs, until: Math.floor(Date.now() / 1000) + 180 } };
  return { pair: { step: which as "code", ...(which !== "code" && { shown }) } };
}
