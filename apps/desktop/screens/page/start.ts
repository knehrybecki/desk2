// The page that is photographed: the real application on its demo data, plus a handle for the scenes. `start` begins one,
// `setPrefs` changes the language and the theme (project.mjs), `say` and `ring` are steps of scenes ("call").
// This folder is laid over every commit that is photographed, so it uses only what all of them have.
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import type { Shown } from "./parts";
import { kept } from "./seed";

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };

/** What a scene changes in the start of the application: its sessions, their states (`ago`: seconds) and the layout. */
interface Boot { sessions?: Json[]; states?: { ago: number; [key: string]: Json }[]; layout?: Record<string, Json> }

const handle = {
  api: api as unknown as Record<string, unknown>,
  get chats() { return kept.store; },
  setPrefs: (patch: Record<string, unknown>) => setPrefs(patch as never),
  /** Answers of the core that a scene replaces: `{ listSessions: [] }`. */
  answer(answers: Record<string, Json>) {
    for (const [name, value] of Object.entries(answers)) handle.api[name] = async () => structuredClone(value);
  },
  /** Conversations that the demo data does not have: options of `ChatStore.create`. */
  create(list: Record<string, Json>[]) {
    for (const options of list) kept.store?.create(options as never);
  },
  /** What an agent would say: events of `chat://event`, each a second after the one before. */
  say(chatId: string, events: Record<string, Json>[]) {
    // The conversation of a tile that nobody wrote in yet has no process, and the store drops events of such a one.
    const thread = kept.store?.get(chatId);
    if (thread) thread.meta.started = true;
    for (const event of events) kept.store?.handleEvent({ chatId, ...event } as never);
  },
  /** An agent calls: what `call://incoming` brings. */
  ring: (call: Json) => (handle.api.voiceCallStart as (call: Json) => unknown)(call),
  /** Parts of the window that no screen uses yet, by themselves: `[{ name, props, acts }]`. Again, to change what they are given. */
  async parts(list: Shown[]) { (await import("./parts")).show(list); },
  async start({ answers = {}, chats = true, parts, boot, platform }: { answers?: Record<string, Json>; chats?: boolean; parts?: Shown[]; boot?: Boot; platform?: string } = {}) {
    kept.seeded = chats;
    // "Win32": the shortcuts and the words of Desk on Windows.
    if (platform) Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
    handle.answer(answers);
    if (boot) {
      const own = await api.bootstrap();
      const now = Math.floor(Date.now() / 1000);
      const states = (boot.states ?? []).map(({ ago, ...state }) => ({ event: "", message: null, sessionId: null, ...state, ts: now - ago }));
      handle.answer({ bootstrap: { ...own, sessions: boot.sessions ?? own.sessions, states, layout: { ...own.layout, ...boot.layout } } as unknown as Json, ...(boot.sessions && { listSessions: boot.sessions }) });
    }
    await document.fonts.ready;
    await Promise.all([...document.fonts].map((font) => font.load().catch(() => null)));
    if (parts) return handle.parts(parts);
    await import("../../src/main");
  },
};
(window as unknown as { __desk: typeof handle }).__desk = handle;
