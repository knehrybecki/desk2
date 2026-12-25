import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { translate, type Lang, type MessageKey } from "@/i18n";
import { en } from "@/i18n/en";
import { pl } from "@/i18n/pl";
import { tplEn } from "@/i18n/tpl.en";
import { tplPl } from "@/i18n/tpl.pl";
import { StartView } from "@/routes/start";
import { ChatPane } from "@/components/chat/ChatPane";
import { ChatStore, type ChatBackend, type Thread } from "./chatStore";
import { en as mobileEn } from "../../../mobile/src/i18n/en";
import { pl as mobilePl } from "../../../mobile/src/i18n/pl";
import { words } from "../../../mobile/src/desk/words";

const state = vi.hoisted(() => ({ lang: "pl" as Lang, ownerFirstName: "", threads: [] as Thread[] }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }), useQueries: () => [], useQueryClient: () => ({}) }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate(state.lang, key, vars),
  usePrefs: () => ({ lang: state.lang }),
  getPrefs: () => ({}), setPrefs: vi.fn(),
}));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ ownerFirstName: state.ownerFirstName, projects: [], sessions: [], hiddenSessions: [], states: [], agents: [], accounts: [], branches: {}, dirtyCounts: new Map(), layout: null, setNewProjectOpen: vi.fn() }) }));
// Shell wraps every screen in the real provider, which needs a camera and a DOM.
vi.mock("@/state/gestures", () => ({ useGestures: () => ({ enabled: false, setEnabled: vi.fn() }) }));
vi.mock("@/state/chats", () => ({
  useChats: () => ({ threads: state.threads, store: {}, queue: {} }),
  useChatsCore: () => ({ store: {}, queue: {} }),
  useChatThread: (id: string) => state.threads.find((t) => t.meta.id === id),
}));
vi.mock("@/components/chat/QueueBar", () => ({ QueueBar: () => null }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));

beforeEach(() => {
  // The Start greeting follows the local clock; pin it to the evening.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 20, 20, 0));
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, location: { hash: "" } });
  const store = new ChatStore({} as ChatBackend);
  const id = store.create({ id: "test", cwd: "/sample", projectPath: "/sample", projectName: "sample" });
  state.threads = [store.get(id)!];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each<Lang>(["pl", "en"])("local owner greeting in %s", (lang) => {
  const chat = () => renderToStaticMarkup(<ChatPane threadId="test" go={vi.fn()} />);

  it("passes the Bootstrap owner's first name to the native Start screen", () => {
    state.lang = lang;
    state.ownerFirstName = "Zofia";
    expect(renderToStaticMarkup(<StartView />)).toContain(lang === "pl" ? "Dobry wieczór, Zofia" : "Good evening, Zofia");
  });

  it("greets without a name when the local account name is unavailable", () => {
    state.lang = lang;
    state.ownerFirstName = "";
    const html = renderToStaticMarkup(<StartView />);
    expect(html).toContain(lang === "pl" ? ">Dobry wieczór</h1>" : ">Good evening</h1>");
    expect(html).not.toContain("Adam");
  });

  // Own messages carry a time and actions, no name: the bubble's side says whose they are.
  const ownMessage = () => {
    state.threads[0].chat.turns = [{ id: "u1", role: "user", at: 1000, text: "Test", attachments: [] }];
    const html = chat();
    expect(html).toContain('<div class="bubble say">Test</div>');
    expect(html).toContain('<time class="msg-time">');
    expect(html).not.toMatch(/Zofia|Adam/);
  };

  it("passes the owner to the real conversation template", () => {
    state.lang = lang;
    state.ownerFirstName = "Zofia";
    expect(chat()).toContain(lang === "pl" ? "Od czego zaczynamy, Zofia?" : "What shall we start with, Zofia?");
    ownMessage();
  });

  it("uses a nameless conversation for an empty or whitespace-only name", () => {
    state.lang = lang;
    for (const name of ["", "   "]) {
      state.ownerFirstName = name;
      state.threads[0].chat.turns = [];
      expect(chat()).toContain(lang === "pl" ? "Od czego zaczynamy?" : "What shall we start with?");
      ownMessage();
    }
  });

  it("has no fictional owner in native greetings, voice samples or server-key translations", () => {
    const messages = lang === "pl" ? pl : en;
    const templates = lang === "pl" ? tplPl : tplEn;
    for (const key of ["start.greeting", "call.l1", "srv.ownerKey", "glos.sampleText"] as const) {
      expect(messages[key]).not.toMatch(/Adam/i);
    }
    expect(templates["rz.002"]).not.toMatch(/Adam/i);
  });

  it("never claims that mobile pairing connected to a fictional person's Mac", () => {
    const screens = Object.values(words(lang)).filter((text) => typeof text === "string");
    expect(screens.length).toBeGreaterThan(100);
    for (const text of [...screens, ...Object.values(lang === "pl" ? mobilePl : mobileEn)]) {
      expect(text).not.toMatch(/Adam|MacBook Pro|acme/);
    }
  });
});
