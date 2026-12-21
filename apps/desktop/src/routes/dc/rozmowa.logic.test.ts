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
    actions: {
      newChat: vi.fn(),
      newTempChat: vi.fn(),
      keepTemp: vi.fn(),
      openHandoff: vi.fn(),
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

describe("temporary conversations", () => {
  it("marks a temporary thread and keeps it out of search", () => {
    const thread = {
      meta: {
        id: "t1",
        title: "sekretny pomysł",
        modelIdx: 0,
        effort: 2,
        perm: "yolo" as const,
        cwd: "/tmp/desk-temp",
        projectPath: null,
        projectName: "",
        started: false,
        createdAt: 1,
        tile: null,
        mirror: false,
        temporary: true,
      },
      chat: { items: [], busy: false, pending: null, sessionId: null, error: null },
    };
    const c = new Component(makeProps({ threads: [thread as never], activeId: "t1" }));
    const vals = c.renderVals() as {
      loose: { title: string; temporary?: boolean }[];
      search: (e: { target: { value: string } }) => void;
    };
    expect(vals.loose).toHaveLength(1);
    expect(vals.loose[0].temporary).toBe(true);
    expect(vals.loose[0].title).toBe("sekretny pomysł");

    vals.search({ target: { value: "sekretny" } });
    const after = c.renderVals() as { loose: unknown[] };
    expect(after.loose).toHaveLength(0);
  });
});
