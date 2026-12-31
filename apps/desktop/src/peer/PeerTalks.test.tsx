// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PeerAsk, PeerComputer, PeerFault, PeerTalk } from "@desk2/protocol";

const toast = vi.hoisted(() => vi.fn());
/** `peers` null: the real provider. */
const at = vi.hoisted(() => ({ peers: null as object | null }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("@/state/deskContext", async (orig) => ({ ...(await orig<object>()), useDesk: () => ({ layout: { keys: {} }, paletteOpen: false, locked: false }) }));
vi.mock("./peers", async (orig) => {
  const real = await orig<typeof import("./peers")>();
  return { ...real, usePeers: () => { const peers = real.usePeers(); return at.peers ?? peers; } };
});
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<object>()), useNavigate: () => vi.fn(), useRouterState: () => "/rozmowa" }));

import { emptyChat } from "@/lib/chatModel";
import { readDraft } from "@/lib/composerDrafts";
import { setPrefs } from "@/state/prefs";
import { forgetCards, takeDraft } from "./peerCards";
import { PeerLink } from "./peerLink";
import { HostHead, PeerScreen, PeerStrip } from "./PeerParts";
import { PeerTalks } from "./PeerTalks";
import { PeersProvider, usePeers } from "./peers";
import { sessionsHere } from "./sessionsHere";
import type { PeerTransport } from "./peerApi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PC = { id: "pc", name: "PC w domu", os: "windows", version: "2.0.24", lastSeen: 0 } as PeerComputer;
const never = () => new Promise<never>(() => {});
const row = (slug: string, title: string, more: Partial<PeerTalk> = {}): PeerTalk => ({ slug, title, projectName: "", at: Date.now(), agent: "claude", status: "", unread: false, ...more });
let root: Root, host: HTMLElement, link: PeerLink, asked: PeerAsk[], choose: ReturnType<typeof vi.fn>;

async function open({ can = ["talks"], off = false, approvals = true, pending = false } = {}) {
  const rights = { sessions: true, approvals, files: true };
  const board = { rev: "b", rights, home: "", owner: "", projects: [], sessions: [], hidden: [], states: [], branches: [], dirty: [], missing: [], layout: {}, agents: [], chats: [] };
  const rows = [row("talk:chat-1", "Oferta", { status: "waiting", now: "Chce wysłać plik" }), row("talk:chat-2", "Faktury")];
  const answer = async (ask: PeerAsk): Promise<unknown> => {
    if (off) throw { code: "offline", message: "" } satisfies PeerFault;
    asked.push(ask);
    switch (ask.kind) {
      case "board": return ask.wait ? never() : board;
      case "talks": return ask.after ? never() : { rev: "t", rows, order: rows.map((r) => r.slug), cut: 0 };
      case "newTalk": return { slug: "talk:chat-new" };
      case "chats": {
        if (ask.want[0]!.after) return never();
        const chat = { ...emptyChat(), turns: undefined, ...(pending && { pending: { id: "r1", tool: "Bash", summary: "{\"command\":\"ls\"}" } }) };
        return { chats: ask.want.map(({ slug }) => ({ slug, rev: "c", meta: { id: "x", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "C:\\talks", projectPath: null, projectName: "", started: true, createdAt: 0 }, chat, turns: [], revs: [], cut: false, queue: [] })) };
      }
      default: return {};
    }
  };
  const transport = {
    look: async () => { if (off) throw { code: "offline", message: "" }; return { name: "PC", os: "windows", locked: false, version: "", peer: { protocol: 1, oldest: 1, can }, rights, route: null }; },
    ask: async (_: string, ask: PeerAsk) => ({ data: await answer(ask), route: null }), sendFile: async () => "", hold: async () => true,
  } as unknown as PeerTransport;
  link = new PeerLink("pc", transport);
  choose = vi.fn();
  at.peers = { computers: [PC], on: null, link: null, choose: vi.fn(), talks: { on: PC, link, choose }, news: new Map(), wanted: { current: null }, forget: vi.fn(), setPairing: vi.fn() };
  link.start();
  await act(async () => root.render(all(<PeerScreen version="2.0.24" sessions={() => null} talks={() => <PeerTalks computer={PC} link={link} />}>TEN MAC</PeerScreen>)));
  await settle();
}
const all = (children: ReactNode) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const settle = () => act(async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
});
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
  setPrefs({ lang: "pl" });
  localStorage.clear();
  forgetCards();
  takeDraft();
  asked = [];
  toast.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { if (at.peers) link.stop(); await act(async () => root.unmount()); host.remove(); at.peers = null; window.location.hash = ""; });

it("with Sesje on another computer Rozmowy are of this one, and the choice of one leaves the other alone", async () => {
  window.location.hash = "#/rozmowa?peer=on";
  let sessions: string | undefined;
  const Sessions = () => { sessions = usePeers().on?.name; return null; };
  await act(async () => root.render(all(<PeersProvider>
    <Sessions /><PeerStrip locked={false} />
    <PeerScreen version="2.0.24" sessions={() => null} talks={(on, there) => <PeerTalks computer={on} link={there} />}>TEN MAC<HostHead talks count={1} /></PeerScreen>
  </PeersProvider>)));
  await settle();
  const strip = () => host.querySelector(".pk-strip")?.textContent ?? "";
  const pick = async (nth: number) => {
    await click(host.querySelector(".pk-head .se-host"));
    await click(host.querySelectorAll('.pk-head [role="menuitemradio"]')[nth]);
  };
  const here = () => {
    expect(host.textContent).toContain("TEN MAC");
    expect(strip()).toMatch(/^Rozmowy: Ten .*Sesje masz otwarte na PC w domu\.$/);
    expect(sessions).toBe("PC w domu");
  };
  here();
  await pick(1);
  expect(host.textContent).not.toContain("TEN MAC");
  expect(host.textContent).toContain("Faktury z grudnia");
  expect(strip()).toContain("Pracujesz na: PC w domu");
  await pick(0);
  here();
  // A session of this computer was opened from here: Sesje come back too.
  await act(async () => sessionsHere());
  expect(sessions).toBeUndefined();
  expect(strip()).toBe("");
});

it("lists the conversations there, opens one, begins a new one, and one click goes back to this computer", async () => {
  await open();
  expect(host.querySelector('[data-wait="true"]')?.textContent).toContain("Oferta");
  await click([...host.querySelectorAll(".conv-main")].find((b) => b.textContent?.includes("Faktury")));
  expect(asked).toContainEqual(expect.objectContaining({ kind: "chats", want: [expect.objectContaining({ slug: "talk:chat-2" })] }));
  expect(host.querySelector(".composer textarea")).toBeTruthy();
  await click(host.querySelector(".new-chat"));
  expect(asked.filter((a) => a.kind === "newTalk")).toHaveLength(1);
  expect([...host.querySelectorAll(".ptab")].map((t) => t.getAttribute("data-on"))).toEqual(["true", "false"]);
  await click(host.querySelector(".pk-head .se-host"));
  await click(host.querySelector('.pk-head [role="menuitemradio"]'));
  expect(choose).toHaveBeenLastCalledWith(null);
});

it("takes what was written along when the computer is changed under the field", async () => {
  await open();
  await click(host.querySelector(".new-chat"));
  const field = host.querySelector<HTMLTextAreaElement>(".composer textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Napisz list");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(host.querySelector('.comp-meta .meta-btn[title="Gdzie działa agent"]'));
  await click(host.querySelectorAll(".comp-meta .choice")[0]);
  expect(choose).toHaveBeenLastCalledWith(null);
  expect(takeDraft()).toEqual({ text: "Napisz list", attachments: [] });
  expect(readDraft(link.threads.idOf("talk:chat-new")).text).toBe("");
});

it("without the right to approvals no request can be allowed from here", async () => {
  await open({ approvals: false, pending: true });
  await click([...host.querySelectorAll(".conv-main")].find((b) => b.textContent?.includes("Faktury")));
  const allow = [...host.querySelectorAll<HTMLButtonElement>("button")].filter((b) => /^(Zezwól|Zawsze)/.test(b.textContent?.trim() ?? ""));
  expect(allow.length).toBeGreaterThan(0);
  expect(allow.every((b) => b.disabled)).toBe(true);
});

it.each([["does not answer", { off: true }, "nie odpowiada"], ["is from before Rozmowy", { can: ["board", "chat"] }, "Zaktualizuj Deska"]])("a computer that %s leaves the way to Rozmowy of this one", async (_, how, title) => {
  await open(how);
  expect(host.querySelector("h2")?.textContent).toContain(title);
  expect(host.textContent).not.toContain("TEN MAC");
  expect(asked.some((a) => a.kind === "talks")).toBe(false);
  await click(button("Rozmawiaj na tym komputerze") ?? button("Rozmawiaj na tym Macu"));
  expect(choose).toHaveBeenLastCalledWith(null);
});
