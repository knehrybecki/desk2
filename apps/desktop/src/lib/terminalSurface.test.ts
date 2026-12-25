import { describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_SCROLLBACK,
  FULL_SCROLLBACK,
  HIDDEN_BYTES,
  HIDDEN_FALLBACK_BYTES,
  TerminalSurface,
  paneRestorePayload,
  type PaneRestore,
  type TerminalSink,
} from "./terminalSurface";
import { attachWebglRenderer, type WebglAddonLike } from "./terminalWebgl";

function fakeSink() {
  const writes: string[] = [];
  const refreshes: Array<[number, number]> = [];
  let scrollback = FULL_SCROLLBACK;
  let cursorBlink = true;
  let resetCount = 0;
  const sink: TerminalSink = {
    rows: 24,
    write(data) {
      writes.push(typeof data === "string" ? data : new TextDecoder().decode(data));
    },
    refresh(start, end) {
      refreshes.push([start, end]);
    },
    reset() {
      resetCount += 1;
      writes.push("<reset>");
    },
    setScrollback(n) {
      scrollback = n;
    },
    setCursorBlink(on) {
      cursorBlink = on;
    },
  };
  return {
    sink,
    writes,
    refreshes,
    get scrollback() {
      return scrollback;
    },
    get cursorBlink() {
      return cursorBlink;
    },
    get resetCount() {
      return resetCount;
    },
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("terminal surface visibility", () => {
  it("does not write or refresh while the tab is hidden", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    await surface.setVisible(false);
    surface.push(bytes("secret-output"));
    expect(fake.writes).toEqual([]);
    expect(fake.refreshes).toEqual([]);
    expect(surface.pendingBytes).toBeGreaterThan(0);
  });

  it("flushes buffered output in order when the tab becomes visible", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    await surface.setVisible(false);
    surface.push(bytes("one"));
    surface.push(bytes("two"));
    await surface.setVisible(true);
    expect(fake.writes.join("")).toBe("onetwo");
    expect(fake.refreshes.length).toBeGreaterThan(0);
    expect(surface.pendingBytes).toBe(0);
  });

  it("keeps writing immediately while the tab stays visible", () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    surface.push(bytes("live"));
    expect(fake.writes).toEqual(["live"]);
  });

  it("loses nothing across two hide/show cycles", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    surface.push(bytes("a"));
    await surface.setVisible(false);
    surface.push(bytes("b"));
    await surface.setVisible(true);
    await surface.setVisible(false);
    surface.push(bytes("c"));
    await surface.setVisible(true);
    expect(fake.writes.join("")).toBe("abc");
  });
});

describe("terminal surface scrollback", () => {
  it("shrinks in-memory scrollback while hidden and restores the full size when shown", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    await surface.setVisible(false);
    expect(fake.scrollback).toBe(BACKGROUND_SCROLLBACK);
    expect(fake.cursorBlink).toBe(false);
    await surface.setVisible(true);
    expect(fake.scrollback).toBe(FULL_SCROLLBACK);
    expect(fake.cursorBlink).toBe(true);
  });

  it("restores full history from capture when the tab is shown again", async () => {
    const fake = fakeSink();
    const capture = vi.fn(async (): Promise<PaneRestore> => ({
      ansi: "old-line\nnew-line",
      cursorX: 3,
      cursorY: 1,
      cols: 80,
      rows: 24,
      alternate: false,
    }));
    const surface = new TerminalSurface(fake.sink, { capture });
    surface.push(bytes("old-line\r\n"));
    await surface.setVisible(false);
    surface.push(bytes("new-line"));
    await surface.setVisible(true);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(fake.resetCount).toBe(1);
    expect(fake.writes.join("")).toContain("old-line");
    expect(fake.writes.join("")).toContain("new-line");
    expect(fake.writes.join("")).toContain("\x1b[2;4H");
    expect(fake.scrollback).toBe(FULL_SCROLLBACK);
  });

  it("does not drop bytes that arrive while capture is in flight", async () => {
    const fake = fakeSink();
    let release: (value: PaneRestore) => void = () => {};
    const capture = () =>
      new Promise<PaneRestore>((resolve) => {
        release = resolve;
      });
    const surface = new TerminalSurface(fake.sink, { capture });
    await surface.setVisible(false);
    surface.push(bytes("hidden"));
    const shown = surface.setVisible(true);
    surface.push(bytes("during"));
    release({
      ansi: "history",
      cursorX: 0,
      cursorY: 0,
      cols: 80,
      rows: 24,
      alternate: false,
    });
    await shown;
    expect(fake.writes.join("")).toContain("history");
    expect(fake.writes.join("")).toContain("during");
  });

  it("falls back to the buffered flush when capture fails", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink, {
      capture: async () => {
        throw new Error("no tmux");
      },
    });
    await surface.setVisible(false);
    surface.push(bytes("kept"));
    await surface.setVisible(true);
    expect(fake.writes.join("")).toBe("kept");
    expect(fake.resetCount).toBe(0);
  });

  it("caps buffered fallback bytes while hidden so noisy tmux tabs cannot leak memory", async () => {
    const fake = fakeSink();
    const surface = new TerminalSurface(fake.sink);
    await surface.setVisible(false);
    const chunk = new Uint8Array(32 * 1024).fill(65);
    for (let i = 0; i < 20; i += 1) {
      surface.push(chunk);
    }
    expect(surface.pendingBytes).toBeLessThanOrEqual(HIDDEN_FALLBACK_BYTES);
    expect(surface.pendingBytes).toBeGreaterThan(0);
    expect(fake.writes).toEqual([]);
  });
});

describe("a terminal that keeps its history", () => {
  const open = () => {
    const fake = fakeSink();
    const capture = vi.fn(async () => null);
    return { fake, capture, surface: new TerminalSurface(fake.sink, { capture, keepHistory: true }) };
  };

  it("gets only what came while it was hidden, without a replay", async () => {
    const { fake, capture, surface } = open();
    surface.push(bytes("\x1b]52;c;c3Rhcnk=\x07old"));
    await surface.setVisible(false);
    expect(fake.scrollback).toBe(FULL_SCROLLBACK);
    surface.push(bytes("new"));
    fake.writes.length = 0;
    await surface.setVisible(true);
    expect(fake.writes).toEqual(["new"]);
    expect(fake.resetCount).toBe(0);
    expect(capture).not.toHaveBeenCalled();
  });

  it("takes in a lot of output while still hidden", async () => {
    const { fake, surface } = open();
    await surface.setVisible(false);
    surface.push(new Uint8Array(HIDDEN_BYTES).fill(97));
    expect(surface.pendingBytes).toBe(0);
    expect(fake.writes.join("")).toHaveLength(HIDDEN_BYTES);
    expect(fake.refreshes).toEqual([]);
  });
});

describe("pane restore payload", () => {
  it("turns capture newlines into CRLF and places the cursor", () => {
    expect(
      paneRestorePayload({
        ansi: "alpha\nbeta",
        cursorX: 2,
        cursorY: 4,
        cols: 80,
        rows: 24,
        alternate: false,
      }),
    ).toBe("alpha\r\nbeta\x1b[0m\x1b[5;3H");
  });
});

describe("webgl renderer fallback", () => {
  it("falls back when the context is lost and recovers on the next attach", () => {
    const disposed: string[] = [];
    let loss: (() => void) | undefined;
    class FakeAddon implements WebglAddonLike {
      onContextLoss(cb: () => void) {
        loss = cb;
        return { dispose() {} };
      }
      dispose() {
        disposed.push("addon");
      }
    }
    const loaded: FakeAddon[] = [];
    const term = {
      loadAddon(addon: FakeAddon) {
        loaded.push(addon);
      },
    };
    const first = attachWebglRenderer(term, FakeAddon);
    expect(first).not.toBeNull();
    expect(loaded).toHaveLength(1);
    loss?.();
    expect(disposed).toEqual(["addon"]);
    const second = attachWebglRenderer(term, FakeAddon);
    expect(second).not.toBeNull();
    expect(loaded).toHaveLength(2);
  });

  it("returns null when WebGL cannot start", () => {
    class Broken {
      constructor() {
        throw new Error("no webgl");
      }
    }
    const term = { loadAddon() {} };
    expect(attachWebglRenderer(term, Broken as unknown as new () => WebglAddonLike)).toBeNull();
  });
});
