import { beforeEach, describe, expect, it, vi } from "vitest";

const openExternal = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/api", () => ({ api: { openExternal }, isTauriRuntime: () => false }));

import {
  agentOpened,
  closeBeside,
  closeLinkMenu,
  linkIntent,
  linkState,
  openBeside,
  openLink,
  registerBesideHost,
  setSystemBrowser,
  takePendingUrl,
  webUrl,
} from "./links";
import { registerVisibleChat } from "./visibleChats";

const click = (over: Partial<MouseEvent> = {}) => ({
  metaKey: false, ctrlKey: false, shiftKey: false, clientX: 40, clientY: 60, detail: 1, preventDefault: vi.fn(), ...over,
});

beforeEach(() => {
  closeLinkMenu();
  closeBeside();
  takePendingUrl();
  setSystemBrowser(undefined);
  openExternal.mockClear();
});

describe("web links in a session", () => {
  it("accepts only http(s) addresses", () => {
    expect(webUrl("https://allegro.pl/kategoria/meble")).toBe("https://allegro.pl/kategoria/meble");
    expect(webUrl(" http://localhost:5173 ")).toBe("http://localhost:5173/");
    expect(webUrl("javascript:alert(1)")).toBeNull();
    expect(webUrl("file:///etc/passwd")).toBeNull();
    expect(webUrl("src/main.ts")).toBeNull();
  });

  it("maps clicks: plain = menu, ⌘ = system browser, ⇧⌘ = beside the session", () => {
    expect(linkIntent(click(), true)).toBe("menu");
    expect(linkIntent(click({ metaKey: true }), true)).toBe("system");
    expect(linkIntent(click({ metaKey: true, shiftKey: true }), true)).toBe("beside");
    expect(linkIntent(click({ ctrlKey: true }), false)).toBe("system");
    expect(linkIntent(click({ ctrlKey: true, shiftKey: true }), false)).toBe("beside");
    expect(linkIntent(click({ metaKey: true }), false)).toBe("menu");
  });

  it("a plain click opens the menu at the pointer and never leaves the page", () => {
    const event = click();
    expect(openLink(event, "https://allegro.pl/")).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(linkState().menu).toEqual({ url: "https://allegro.pl/", x: 40, y: 60 });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("ignores anything that is not a web link", () => {
    const event = click();
    expect(openLink(event, "javascript:alert(1)")).toBe(false);
    expect(linkState().menu).toBeNull();
  });

  it("⌘ click uses the browser chosen in settings", () => {
    setSystemBrowser("brave");
    openLink(click({ metaKey: true, ctrlKey: true }), "https://allegro.pl/");
    expect(openExternal).toHaveBeenCalledWith("https://allegro.pl/", "brave");
  });

  it("opens beside the session only where a session is on screen, and hands the address over once", () => {
    expect(openBeside("https://allegro.pl/")).toBe(false);
    expect(linkState().open.size).toBe(0);

    const leave = registerBesideHost();
    expect(openBeside("https://allegro.pl/")).toBe(true);
    expect([...linkState().open]).toEqual(["desk"]);
    // React StrictMode runs effects twice: the second run must not open a second tab.
    expect(takePendingUrl()).toBe("https://allegro.pl/");
    expect(takePendingUrl()).toBeNull();
    leave();
    expect(openBeside("https://allegro.pl/")).toBe(false);
  });

  it("shows a page an agent opens beside its own conversation, and a bot's page in the bot's pane", () => {
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000 });
    try {
      // A session nobody looks at must not open anything over the one on screen.
      expect(agentOpened({ chat: "tile:a", session: "desk" })).toBe(false);
      expect(linkState().open.size).toBe(0);
      const leave = registerVisibleChat("tile:a");
      expect(agentOpened({ chat: "tile:a", session: "desk" })).toBe(true);
      expect([...linkState().open]).toEqual(["desk"]);

      // Closed with ✕ while the agent works: its next page does not bring the pane back at once.
      closeBeside();
      expect(agentOpened({ chat: "tile:a", session: "desk" })).toBe(false);
      expect(linkState().open.size).toBe(0);
      vi.advanceTimersByTime(11 * 60_000);
      expect(agentOpened({ chat: "tile:a", session: "desk" })).toBe(true);
      leave();
      closeBeside();

      // The bot works while the person is elsewhere: its pane is open when they come to the bot.
      expect(agentOpened({ chat: "bot:a", session: "bot:a" })).toBe(false);
      expect([...linkState().open]).toEqual(["bot:a"]);
      closeBeside("bot:a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("closed by the person, it stays closed on the way back to a session", () => {
    const leave = registerBesideHost();
    openBeside("https://allegro.pl/");
    closeBeside();
    leave();
    // Another session or screen, and back.
    const back = registerBesideHost();
    expect(linkState().open.size).toBe(0);
    expect(takePendingUrl()).toBeNull();
    openBeside();
    expect([...linkState().open], "only when asked for").toEqual(["desk"]);
    back();
  });

  it("every bot has its own browser, apart from the one beside sessions", () => {
    const leaveA = registerBesideHost("bot:a");
    openBeside("https://allegro.pl/");
    leaveA();
    const leaveB = registerBesideHost("bot:b");
    expect([...linkState().open]).toEqual(["bot:a"]);
    // Bot b never gets the page of bot a.
    expect(takePendingUrl("bot:b")).toBeNull();
    expect(takePendingUrl()).toBeNull();
    openBeside();
    expect([...linkState().open]).toEqual(["bot:a", "bot:b"]);
    expect(takePendingUrl("bot:b")).toBeNull();
    closeBeside("bot:a");
    closeBeside("bot:b");
    expect(linkState().open.size).toBe(0);
    leaveB();
  });
});
