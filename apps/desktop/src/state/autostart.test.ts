import { describe, expect, it, vi } from "vitest";
import { createAutostartScheduler, runAutostartQueue, selectAutostartPaths } from "./autostart";

describe("selectAutostartPaths", () => {
  it("selects autostart projects without running sessions and deduplicates entries", () => {
    const result = selectAutostartPaths(
      ["/p/acme", "/p/shop", "/p/acme", "   ", "/p/docs/"],
      [{ path: "/p/shop" }, { path: "/p/docs" }],
    );
    expect(result).toEqual(["/p/acme"]);
  });

  it("matches running paths regardless of trailing slashes", () => {
    const result = selectAutostartPaths(
      ["/p/acme/", "/p/other"],
      [{ path: "/p/acme" }],
    );
    expect(result).toEqual(["/p/other"]);
  });

  it("returns empty array when every autostart session is already running", () => {
    expect(selectAutostartPaths(["/p/a", "/p/b"], [{ path: "/p/a" }, { path: "/p/b" }])).toEqual([]);
  });

  it("preserves root paths", () => {
    expect(selectAutostartPaths(["/"], [{ path: "/" }])).toEqual([]);
    expect(selectAutostartPaths(["/"], [])).toEqual(["/"]);
  });
});

describe("runAutostartQueue", () => {
  it("re-reads live sessions before each launch and skips projects opened mid-startup", async () => {
    const live: { path: string }[] = [];
    const opened: string[] = [];
    const listSessions = vi.fn(async () => [...live]);
    const openSession = vi.fn(async (path: string) => {
      opened.push(path);
      live.push({ path });
      // Simulate user opening project /p/b with a different agent while /p/a launches.
      if (path === "/p/a") live.push({ path: "/p/b" });
    });

    const remaining = await runAutostartQueue({
      queue: ["/p/a", "/p/b", "/p/c"],
      listSessions,
      openSession,
      isLocked: () => false,
    });

    expect(remaining).toEqual([]);
    expect(listSessions).toHaveBeenCalledTimes(3);
    expect(opened).toEqual(["/p/a", "/p/c"]);
  });

  it("pauses on lock and resumes remaining entries after unlock", async () => {
    let locked = false;
    const live: { path: string }[] = [];
    const opened: string[] = [];
    const paused = vi.fn();

    const first = await runAutostartQueue({
      queue: ["/p/a", "/p/b", "/p/c"],
      listSessions: async () => [...live],
      openSession: async (path) => {
        opened.push(path);
        live.push({ path });
        if (path === "/p/a") locked = true;
      },
      isLocked: () => locked,
      onPausedByLock: paused,
    });

    expect(first).toEqual(["/p/b", "/p/c"]);
    expect(opened).toEqual(["/p/a"]);
    expect(paused).toHaveBeenCalledExactlyOnceWith(["/p/b", "/p/c"]);

    // Unlock and suppose /p/b was started externally while locked.
    locked = false;
    live.push({ path: "/p/b" });
    const second = await runAutostartQueue({
      queue: first,
      listSessions: async () => [...live],
      openSession: async (path) => {
        opened.push(path);
        live.push({ path });
      },
      isLocked: () => locked,
    });

    expect(second).toEqual([]);
    expect(opened).toEqual(["/p/a", "/p/c"]);
  });

  it("keeps the current project in remaining when lock occurs during openSession", async () => {
    let locked = false;
    const paused = vi.fn();
    const remaining = await runAutostartQueue({
      queue: ["/p/a", "/p/b"],
      listSessions: async () => [],
      openSession: async () => {
        locked = true;
        throw new Error("desk is locked");
      },
      isLocked: () => locked,
      onPausedByLock: paused,
    });

    expect(remaining).toEqual(["/p/a", "/p/b"]);
    expect(paused).toHaveBeenCalledExactlyOnceWith(["/p/a", "/p/b"]);
  });

  it("stops with an error notice if reading live sessions fails", async () => {
    const onError = vi.fn();
    const openSession = vi.fn();
    const remaining = await runAutostartQueue({
      queue: ["/p/a", "/p/b"],
      listSessions: async () => {
        throw new Error("tmux unavailable");
      },
      openSession,
      isLocked: () => false,
      onError,
    });

    expect(remaining).toEqual(["/p/a", "/p/b"]);
    expect(openSession).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe("createAutostartScheduler", () => {
  it("resumes remaining entries when unlocked during onAfterBatch after a mid-launch lock", async () => {
    let locked = false;
    const live: { path: string }[] = [];
    const opened: string[] = [];
    const paused = vi.fn();
    let releaseAfterBatch!: () => void;
    let enteredAfterBatch!: () => void;
    const afterBatchEntered = new Promise<void>((res) => {
      enteredAfterBatch = res;
    });
    const afterBatchGate = new Promise<void>((res) => {
      releaseAfterBatch = res;
    });
    let batchCount = 0;

    const scheduler = createAutostartScheduler({
      listSessions: async () => [...live],
      openSession: async (path) => {
        opened.push(path);
        live.push({ path });
        // Lock happens while launching /p/a so /p/b is paused after /p/a finishes.
        if (path === "/p/a") locked = true;
      },
      isLocked: () => locked,
      onPausedByLock: paused,
      onAfterBatch: async () => {
        batchCount += 1;
        if (batchCount === 1) {
          enteredAfterBatch();
          await afterBatchGate;
        }
      },
    });

    scheduler.init(["/p/a", "/p/b"]);
    const firstRun = scheduler.kick();
    await afterBatchEntered;

    // Queue is paused waiting inside onAfterBatch; user unlocks now.
    expect(paused).toHaveBeenCalledExactlyOnceWith(["/p/b"]);
    expect(scheduler.isRunning).toBe(true);
    locked = false;
    // Simulates the React effect re-running on unlock while the previous batch is still finishing.
    await scheduler.kick();

    releaseAfterBatch();
    await firstRun;

    expect(opened).toEqual(["/p/a", "/p/b"]);
    expect(scheduler.remaining).toEqual([]);
    expect(scheduler.isRunning).toBe(false);
    expect(batchCount).toBe(2);
  });

  it("does not spin-retry when listSessions fails while unlocked", async () => {
    const onError = vi.fn();
    const listSessions = vi.fn(async () => {
      throw new Error("tmux down");
    });
    const scheduler = createAutostartScheduler({
      listSessions,
      openSession: vi.fn(async () => {}),
      isLocked: () => false,
      onError,
    });
    scheduler.init(["/p/a", "/p/b"]);
    await scheduler.kick();
    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(scheduler.remaining).toEqual(["/p/a", "/p/b"]);
  });
});
