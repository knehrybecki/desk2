import { afterEach, describe, expect, it, vi } from "vitest";
import { Component, type RozmowaProps } from "./rozmowa.logic";

function makeProps(over: Partial<RozmowaProps> = {}): RozmowaProps {
  return {
    threads: [],
    activeId: "",
    projects: [],
    project: "",
    recent: [],
    saved: [],
    bots: [],
    actions: {
      newChat: vi.fn(),
      pick: vi.fn(),
      closeTab: vi.fn(),
      chooseProject: vi.fn(),
      resumeRecent: vi.fn(),
      openSaved: vi.fn(),
      renameSaved: vi.fn(),
      removeSaved: vi.fn(),
      pinActive: vi.fn(),
      isPinned: false,
      resumeInTile: vi.fn(),
      canResume: false,
      openBot: vi.fn(),
      newBot: vi.fn(),
    },
    tr: (t) => t,
    toast: vi.fn(),
    ...over,
  };
}

function keyEv(over: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    preventDefault: vi.fn(),
    ...over,
  } as unknown as KeyboardEvent;
}

describe("rozmowa.logic shortcut registry integration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the shared chat binding instead of hardcoded Cmd+R", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const newChat = vi.fn();
    const base = makeProps({ keys: { chat: "⌘⌥N" } });
    base.actions.newChat = newChat;
    const c = new Component(base);
    const vals = c.renderVals() as {
      chatKey: string;
      keys: (e: KeyboardEvent) => void;
    };

    expect(vals.chatKey).toBe("⌘⌥N");

    vals.keys(keyEv({ metaKey: true, key: "r" }));
    expect(newChat).not.toHaveBeenCalled();

    vals.keys(keyEv({ metaKey: true, altKey: true, key: "˜", code: "KeyN" }));
    expect(newChat).toHaveBeenCalledTimes(1);
  });

  it("still matches default Cmd+R when chat is not overridden", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const newChat = vi.fn();
    const base = makeProps({ keys: {} });
    base.actions.newChat = newChat;
    const c = new Component(base);
    const vals = c.renderVals() as {
      chatKey: string;
      keys: (e: KeyboardEvent) => void;
    };

    expect(vals.chatKey).toBe("⌘R");
    vals.keys(keyEv({ metaKey: true, key: "r" }));
    expect(newChat).toHaveBeenCalledTimes(1);
  });
});
