// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Layout, PeerAsk, PeerComputer, PeerFault } from "@desk2/protocol";

const copied = vi.hoisted(() => vi.fn(async (_: string) => {}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/clipboard", async (orig) => ({ ...(await orig<object>()), copyText: copied }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));

import { emptyChat } from "@/lib/chatModel";
import { setPrefs } from "@/state/prefs";
import type { PeerTransport } from "./peerApi";
import { PeerChatPane } from "./PeerChatPane";
import { PeerLink } from "./peerLink";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SLUG = "shop-claude-1";
const COMPUTER = { id: "pc", name: "PC w domu", os: "windows", version: "2.0.21", lastSeen: 0 } as PeerComputer;
const ALL = Array.from({ length: 200 }, (_, i) => ({ rev: `r${i}`, turn: { id: `u${i}`, role: "user", text: `Pytanie ${i}.`, attachments: [], at: i } }));
const never = () => new Promise<never>(() => {});
let root: Root, host: HTMLElement, link: PeerLink;

/** The other computer gives 60 messages at a time. `breaks`: after that many answers the connection is gone. */
async function open({ breaks = Infinity, files = true } = {}) {
  const rights = { sessions: true, approvals: true, files };
  const board = { rev: "b", rights, home: "", owner: "", projects: [], sessions: [{ slug: SLUG, path: "C:\\shop", agent: "claude", instance: 0 }], hidden: [], states: [], branches: [], dirty: [], missing: [], layout: {}, agents: [], chats: [] };
  let older = 0;
  const answer = async (ask: PeerAsk): Promise<unknown> => {
    if (ask.kind === "board") return ask.wait ? never() : board;
    if (ask.kind === "chats") {
      if (ask.want[0]!.after) return never();
      const turns = ALL.slice(-60);
      return { chats: [{ slug: SLUG, rev: "c", meta: { id: "x", title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "C:\\shop", started: true, createdAt: 0 }, chat: { ...emptyChat(), turns: undefined }, turns, revs: turns.map((t) => t.rev), cut: true, queue: [] }] };
    }
    if (ask.kind === "older") {
      if (older++ >= breaks) throw { code: "offline", message: "" } satisfies PeerFault;
      const at = ALL.findIndex((t) => t.turn.id === ask.before);
      return { turns: ALL.slice(Math.max(0, at - 60), at), cut: at > 60 };
    }
    return {};
  };
  const transport = { look: async () => ({ name: "PC", os: "windows", locked: false, version: "", peer: {}, rights, route: null }), ask: async (_: string, ask: PeerAsk) => ({ data: await answer(ask), route: null }), sendFile: async () => "", hold: async () => true } as unknown as PeerTransport;
  link = new PeerLink("pc", transport);
  link.start();
  link.watch([SLUG]);
  await vi.waitFor(() => expect(link.threads.get(SLUG)).toBeTruthy());
  await act(async () => root.render(<PeerChatPane link={link} computer={COMPUTER} slug={SLUG} layout={{} as Layout} focusInput={false} />));
}
async function copyAll() {
  act(() => host.querySelector<HTMLElement>(".history")!.focus());
  act(() => void window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: "selectAll", cancelable: true })));
  const e = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { setData: () => {} } });
  act(() => void host.querySelector(".history")!.dispatchEvent(e));
  await act(async () => vi.waitFor(() => expect(toast).toHaveBeenCalled()));
}

beforeEach(() => {
  setPrefs({ lang: "pl" });
  copied.mockClear(); toast.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { link.stop(); await act(async () => root.unmount()); host.remove(); });

it("copies the whole conversation of another computer, without putting the older messages on the screen", async () => {
  await open();
  await copyAll();
  expect(copied.mock.lastCall![0].match(/Pytanie \d+\./g)).toEqual(ALL.map((t) => t.turn.text));
  expect(toast).toHaveBeenLastCalledWith("Skopiowano całą rozmowę. Wiadomości: 200.");
  expect(link.threads.get(SLUG)!.thread.chat.turns).toHaveLength(60);
});

it("says that only a part was copied when the connection goes in the middle", async () => {
  await open({ breaks: 1 });
  await copyAll();
  expect(copied.mock.lastCall![0].match(/Pytanie \d+\./g)).toHaveLength(120);
  expect(toast).toHaveBeenLastCalledWith("Skopiowano tylko część rozmowy. Wiadomości: 120. Wcześniejszych nie udało się wczytać.");
});

it("says at once why no file can be sent", async () => {
  await open({ files: false });
  const why = "Ten komputer nie ma prawa wysyłać plików. Zmienisz to na PC w domu: „Zdalnie i telefon”, „Twoje komputery”.";
  await act(async () => host.querySelector<HTMLButtonElement>(".add-tool")!.click());
  const clip = host.querySelector<HTMLButtonElement>(".plus-menu .choice")!;
  expect([clip.disabled, clip.title]).toEqual([true, why]);
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files: [new File(["x"], "a.png", { type: "image/png" })], items: [], types: ["Files"], getData: () => "" } });
  act(() => void host.querySelector(".composer textarea")!.dispatchEvent(e));
  expect(toast).toHaveBeenCalledWith(why);
});
