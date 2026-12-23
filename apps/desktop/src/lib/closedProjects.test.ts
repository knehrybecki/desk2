import type { Layout, SessionInfo } from "@desk2/protocol";
import { describe, expect, it, vi } from "vitest";
import { ClosedRecords, layoutOf, MAX_RECORDS, putBack, reopenSessions, restoredLayout, type ClosedRecord, type ClosedSession, type RestoreBackend } from "./closedProjects";

const info = (slug: string, more: Partial<SessionInfo> = {}): SessionInfo => ({ slug, path: "/p/crm", agent: "claude", instance: 0, ...more });
const closed = (s: SessionInfo, more: Partial<ClosedSession> = {}): ClosedSession => ({
  info: s, title: s.slug, manager: false, view: "chat", children: [], chat: JSON.stringify({ meta: {}, sessionId: `chat-${s.slug}`, turns: [{}] }), queue: [], ...more,
});
const record = (id: string, sessions: ClosedSession[] = [], more: Partial<ClosedRecord> = {}): ClosedRecord => ({ id, at: 1, kind: "project", name: id, path: "/p/crm", sessions, layout: {}, ...more });
const storage = (limit = Infinity) => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { if (v.length > limit) throw new Error("full"); data.set(k, v); },
  };
};

describe("closed projects", () => {
  it("are there after a restart, newest first, and only the last ones", () => {
    const disk = storage();
    const records = new ClosedRecords(disk);
    for (let i = 0; i <= MAX_RECORDS; i++) records.put(record(`r${i}`));
    records.drop("r5");
    const after = new ClosedRecords(disk).list().map((r) => r.id);
    expect(after[0]).toBe(`r${MAX_RECORDS}`);
    expect(after).toHaveLength(MAX_RECORDS - 1);
    expect(after).not.toContain("r0");
    expect(after).not.toContain("r5");
  });

  it("give up the shown history when the storage is full, but keep the session that goes on", () => {
    const big = JSON.stringify({ meta: { managerMode: true }, sessionId: "s1", turns: ["x".repeat(5_000)] });
    const disk = storage(2_000);
    const records = new ClosedRecords(disk);
    records.put(record("r", [closed(info("a"), { chat: big })]));
    expect(records.list()[0].sessions[0].chat).toBe(big);
    expect(JSON.parse(new ClosedRecords(disk).list()[0].sessions[0].chat!)).toEqual({ meta: { managerMode: true }, sessionId: "s1", turns: [] });
  });

  it("ignores a damaged record", () => {
    const disk = storage();
    disk.setItem("desk2.closed", '[{"id":"x"},null,5]');
    expect(new ClosedRecords(disk).list()).toEqual([]);
  });
});

describe("places in the layout", () => {
  const layout = (more: Partial<Layout>) => ({ lanes: [[]], titles: {}, colors: {}, runs: {}, autostart: [], extraFolders: [], ...more }) as unknown as Layout;

  it("puts keys back beside their old neighbours", () => {
    const own = (k: string) => ["b", "c"].includes(k);
    expect(putBack(["a", "d", "new"], ["a", "b", "c", "d"], own, (k) => k)).toEqual(["a", "b", "c", "d", "new"]);
    expect(putBack(["d"], ["b", "c", "d"], own, (k) => k)).toEqual(["b", "c", "d"]);
    expect(putBack(["x"], ["b"], own, (k) => k)).toEqual(["x", "b"]);
  });

  it("gives back names, order and lanes, also under a new slug", () => {
    const lead = info("crm-0");
    const kid = info("crm-1", { instance: 1 });
    const before = layout({ lanes: [["/p/crm", "claude#1:/p/crm"], ["/p/shop"]], sessionOrder: ["crm-0", "crm-1", "shop"], titles: { "crm-0": "Szef", shop: "Sklep" }, pinned: ["crm-0"] });
    const slice = layoutOf(before, [lead, kid], null);
    expect(slice.titles).toEqual({ "crm-0": "Szef" });
    const now = layout({ lanes: [[], ["/p/shop"]], sessionOrder: ["shop"], titles: { shop: "Sklep" } });
    const next = restoredLayout(now, record("r", [closed(lead), closed(kid)], { layout: slice }), new Map([["crm-0", info("crm-2", { instance: 2 })], ["crm-1", kid]]));
    expect(next.lanes).toEqual([["claude#2:/p/crm", "claude#1:/p/crm"], ["/p/shop"]]);
    expect(next.sessionOrder).toEqual(["crm-2", "crm-1", "shop"]);
    expect(next.titles).toEqual({ "crm-2": "Szef", shop: "Sklep" });
    expect(next.pinned).toEqual(["crm-2"]);
    // A project that stayed on the list keeps what the person did with it since.
    expect(next.autostart).toBeUndefined();
  });

  it("brings a removed project back to the list with all its settings", () => {
    const before = layout({ autostart: ["/p/crm", "/p/shop"], projectOrder: ["/p/crm", "/p/shop"], colors: { "/p/crm": 3 }, titles: { "project:/p/crm": "CRM" }, slept: [{ slug: "z", path: "/p/crm", agent: "claude", instance: 4, account: null, sessionId: null }] });
    const slice = layoutOf(before, [], "/p/crm");
    const next = restoredLayout(layout({ autostart: ["/p/shop"], projectOrder: ["/p/shop"], hiddenProjects: ["/p/crm", "/p/old"] }), record("r", [], { layout: slice, removed: true }), new Map());
    expect(next).toMatchObject({ autostart: ["/p/crm", "/p/shop"], projectOrder: ["/p/crm", "/p/shop"], colors: { "/p/crm": 3 }, titles: { "project:/p/crm": "CRM" }, hiddenProjects: ["/p/old"], slept: [{ slug: "z" }] });
  });
});

describe("opening closed sessions again", () => {
  const setup = (live: SessionInfo[] = [], holder: RestoreBackend["holder"] = async () => null) => {
    const open = [...live];
    return {
      live: vi.fn(async () => open),
      reopen: vi.fn(async (s: SessionInfo) => {
        const slug = open.some((x) => x.slug === s.slug) ? `${s.slug}-new` : s.slug;
        open.push({ ...s, slug });
        return slug;
      }),
      place: vi.fn(async () => {}),
      holder: vi.fn(holder),
      keepChat: vi.fn(),
      keepQueue: vi.fn(),
    };
  };
  const lead = info("lead", { sessionId: "term-lead", account: "work" });
  const kid = info("kid", { instance: 1, parent: "lead", depth: 1 });
  const queue = [{ id: "q", text: "potem", attachments: [], mode: "later" as const }];

  it("opens the Manager first, in the same conversations, and puts its sessions under it", async () => {
    const backend = setup();
    const { slugs, failed } = await reopenSessions([closed(kid), closed(lead, { manager: true, queue })], backend);
    expect(failed).toEqual([]);
    expect(backend.reopen.mock.calls).toEqual([[lead, 0, "term-lead", undefined], [kid, 1, undefined, undefined]]);
    expect([...slugs]).toEqual([["lead", "lead"], ["kid", "kid"]]);
    expect(backend.keepQueue).toHaveBeenCalledWith("lead", "chat-lead", queue);
    // Before the tile is there: it would start an empty chat.
    expect(backend.keepChat.mock.invocationCallOrder[0]).toBeLessThan(backend.reopen.mock.invocationCallOrder[0]);
    expect(backend.place).toHaveBeenCalledWith("lead", null, 0);
    expect(backend.place).toHaveBeenCalledWith("kid", { slug: "lead" }, 1);
  });

  it("does not touch a new session that took the slug, and moves the tree to the new one", async () => {
    const old = { ...lead, born: 1 };
    const backend = setup([info("lead", { born: 9 }), info("stayed", { instance: 7, depth: 1, born: 3 }), info("reused", { born: 8 })]);
    const { slugs } = await reopenSessions([closed(old, { children: [{ slug: "kid" }, { slug: "stayed", born: 3 }, { slug: "reused", born: 4 }] }), closed(kid)], backend);
    expect(slugs.get("lead")).toBe("lead-new");
    expect(backend.keepChat.mock.calls.map(([slug]) => slug)).toEqual(["lead-new", "kid"]);
    expect(backend.place.mock.calls).toEqual([
      ["lead-new", null, 0],
      ["stayed", { slug: "lead-new", born: 1 }, 1],
      ["kid", { slug: "lead-new", born: 1 }, 1],
    ]);
  });

  it("asks for the Manager it had, not for whoever has the slug of that one now", async () => {
    const backend = setup([info("lead", { born: 9 })]);
    await reopenSessions([closed(kid, { lead: { slug: "lead", born: 1 } })], backend);
    // `place_session` compares when it began.
    expect(backend.place.mock.calls).toEqual([["kid", { slug: "lead", born: 1 }, 1]]);
  });

  it("leads to a conversation that is open already instead of opening it twice", async () => {
    const backend = setup([], async (id) => (id === "chat-lead" ? "elsewhere" : null));
    const { slugs, elsewhere } = await reopenSessions([closed(lead)], backend);
    expect(slugs.get("lead")).toBe("elsewhere");
    expect(elsewhere.has("lead")).toBe(true);
    expect(backend.reopen).not.toHaveBeenCalled();
    expect(backend.place).not.toHaveBeenCalled();
  });

  it("goes on with the chat also when the conversation of the terminal is open elsewhere", async () => {
    const backend = setup([], async (id) => (id === "term-lead" ? "elsewhere" : null));
    await reopenSessions([closed(lead)], backend);
    expect(backend.reopen).toHaveBeenCalledWith(lead, 0, undefined, undefined);
  });

  it("opens the others when one cannot be opened, and says which", async () => {
    const backend = setup();
    backend.reopen.mockRejectedValueOnce(new Error("brak folderu"));
    const { slugs, failed } = await reopenSessions([closed(lead), closed(kid)], backend);
    expect(failed).toMatchObject([{ session: { info: { slug: "lead" } }, error: "brak folderu" }]);
    expect([...slugs.keys()]).toEqual(["kid"]);
  });
});
