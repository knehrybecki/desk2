import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { emptyChat } from "./chatModel";
import { ChatStore, type ChatBackend } from "./chatStore";
import { addRejectedIdea, clearRejectedIdeasCache, getRejectedIdeas, removeRejectedIdea } from "./rejectedIdeas";
import { setAcpAgents, setFreeAgents } from "./tileChat";

const backend = (fileBases: string[] = []) => {
  const calls: string[] = [];
  const b: ChatBackend = {
    start: vi.fn(async (id, agent, cwd, model, effort, perm, resume) => {
      calls.push(`start ${id} ${agent} ${model} ${effort} ${perm}${resume ? ` resume ${resume}` : ""}`);
      return fileBases.shift();
    }),
    send: vi.fn(async (id, text) => void calls.push(`send ${id} ${text}`)),
    interrupt: vi.fn(async (id) => void calls.push(`interrupt ${id}`)),
    answer: vi.fn(async (id, rid, allow) => void calls.push(`answer ${id} ${rid} ${allow}`)),
    close: vi.fn(async (id) => void calls.push(`close ${id}`)),
  };
  return { b, calls };
};
const ev = (id: string, e: Record<string, unknown>) => ({ chatId: id, ...e }) as ChatEvent;
const mk = (fileBases?: string[]) => {
  const { b, calls } = backend(fileBases);
  const s = new ChatStore(b, () => 1000);
  const id = s.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p", perm: "yolo" });
  return { s, id, calls, b };
};

describe("starting an agent ahead of the first message", () => {
  it("starts it once, and the message goes to the one that is there", async () => {
    const { b, calls } = backend();
    let started = () => {};
    b.warm = vi.fn(async (id) => void calls.push(`warm ${id}`));
    b.start = vi.fn(async (id, ...rest) => {
      calls.push(`start ${id} screen=${(rest[6] as { screen?: boolean } | undefined)?.screen}`);
      await new Promise<void>((r) => (started = r));
      return null;
    });
    const s = new ChatStore(b, () => 1000);
    const id = s.create({ id: "live", cwd: "", projectPath: null, projectName: "", perm: "read", screen: true });
    const warming = s.warm(id);
    void s.warm(id);
    // Said before the program has started: it waits for that one.
    const sent = s.send(id, "co widać");
    started();
    await warming;
    await sent;
    expect(calls).toEqual(["start live screen=true", "warm live", "send live co widać"]);
  });

  it("leaves a failed start to the message", async () => {
    const { b, calls } = backend();
    b.warm = vi.fn(async () => {
      throw new Error("no program");
    });
    const s = new ChatStore(b, () => 1000);
    const id = s.create({ id: "live", cwd: "", projectPath: null, projectName: "", perm: "read" });
    await s.warm(id);
    await s.send(id, "co widać");
    expect(calls.filter((c) => c.startsWith("send"))).toEqual(["send live co widać"]);
  });

  it("closes what starts after its chat was closed", async () => {
    const { b, calls } = backend();
    b.warm = vi.fn(async (id) => void calls.push(`warm ${id}`));
    const s = new ChatStore(b, () => 1000);
    const id = s.create({ id: "live", cwd: "", projectPath: null, projectName: "", perm: "read" });
    const warming = s.warm(id);
    await s.close(id);
    await warming;
    expect(calls).not.toContain("warm live");
    expect(calls).toContain("close live");
  });

  it("lets a chat put away while its agent starts be used again", async () => {
    const { b, calls } = backend();
    b.warm = vi.fn(async () => {});
    let started = () => {};
    b.start = vi.fn(async () => {
      await new Promise<void>((r) => (started = r));
      return null;
    });
    const s = new ChatStore(b, () => 1000);
    const id = s.create({ id: "live", cwd: "", projectPath: null, projectName: "", perm: "read" });
    const warming = s.warm(id);
    let away = false;
    void s.suspend(id).then(() => (away = true));
    started();
    await warming;
    await vi.waitFor(() => expect(away).toBe(true));
    expect(calls).toContain("close live");
  });
});

describe("the title of a conversation", () => {
  const first = "dalej nie mgoe odpalić mmcad bo nie widać sesji pod command +p";
  const named = (title: ChatBackend["title"]) => {
    const all = mk();
    all.b.title = title;
    return all;
  };

  it("is the beginning of the message until the model writes one", async () => {
    let answer = (_: string | null) => {};
    const title = vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve; }));
    const { s, id } = named(title);
    await s.send(id, first);
    expect(title).toHaveBeenCalledExactlyOnceWith("claude", undefined, first);
    expect(s.get(id)!.meta.title).toBe(first.slice(0, 52).trimEnd());
    answer("Brak sesji mmcad w palecie");
    await vi.waitFor(() => expect(s.get(id)!.meta.title).toBe("Brak sesji mmcad w palecie"));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s", interrupted: false }));
    s.flush();
    await s.send(id, "dalej");
    expect(title).toHaveBeenCalledTimes(1);
  });

  it("stays as the person wrote it", async () => {
    let answer = (_: string | null) => {};
    const { s, id } = named(() => new Promise((resolve) => { answer = resolve; }));
    await s.send(id, first);
    // Saving even the exact draft locks the name. A string comparison alone loses this rename.
    const name = s.get(id)!.meta.title;
    s.rename(id, name);
    answer("Brak sesji mmcad");
    await Promise.resolve(); await Promise.resolve();
    expect(s.get(id)!.meta.title).toBe(name);
  });

  it("keeps a new subject when a slow first title arrives, without sending the conversation again", async () => {
    let answer = (_: string | null) => {};
    const title = vi.fn(() => new Promise<string | null>(resolve => { answer = resolve; }));
    const { s, id } = named(title);
    const turn = async (text: string, reply = "Gotowe") => {
      await s.send(id, text);
      s.handleEvent(ev(id, { type: "turn_start" }));
      s.handleEvent(ev(id, { type: "text_delta", text: reply }));
      s.handleEvent(ev(id, { type: "turn_end", sessionId: "s", interrupted: false }));
      s.flush();
      return s.get(id)!.meta.title;
    };
    const original = await turn("Napraw koszyk w sklepie", "Sprawdzam naliczanie rabatu.");
    expect(await turn("Popraw naliczanie rabatu przy zakupie")).toBe(original);
    const changed = await turn("[Obraz #1] Zaplanuj urlop nad morzem");
    expect(changed).toBe("Zaplanuj urlop nad morzem");
    answer("Naprawa koszyka");
    for (const ack of ["ok", "tak!", "leć dalej", "super 👍"]) expect(await turn(ack)).toBe(changed);
    expect(title).toHaveBeenCalledTimes(1);
  });

  it("loses the marks an older Desk left in it, but not in a name of the owner", async () => {
    const { s } = mk();
    const old = "[Obraz #1] Napraw koszyk";
    for (const titleSource of ["auto", "manual"] as const) {
      s.create({ id: titleSource, cwd: "/p", projectPath: "/p", projectName: "p", title: old, titleSource });
      await s.send(titleSource, "ok");
      s.handleEvent(ev(titleSource, { type: "turn_end", sessionId: titleSource, interrupted: false }));
    }
    s.flush();
    expect(s.get("auto")!.meta.title).toBe("Napraw koszyk");
    expect(s.get("manual")!.meta.title).toBe(old);
  });

  it("ignores persistent-mode round labels and self-heals previously poisoned titles on seed and hydration", async () => {
    const { s } = mk();
    const id = s.create({ id: "pm", cwd: "/p", projectPath: "/p", projectName: "p", title: "Napraw koszyk w sklepie", titleSource: "auto" });
    s.handleEvent(ev(id, { type: "user_message", text: "↻ Tryb wytrwały · runda 1/50" }));
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "text_delta", text: "Pracuję dalej." }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s", interrupted: false }));
    s.flush();
    expect(s.get(id)!.meta.title).toBe("Napraw koszyk w sklepie");

    // Seed with a poisoned title and empty turns (as keptChats does before disk hydration),
    // then prepend hydrated history: title clears immediately and heals from the last real user message.
    const poisoned = "pm-poisoned";
    s.seed(
      {
        id: poisoned, title: "↻ Tryb wytrwały · runda 1/50", titleSource: "auto",
        modelIdx: 0, effort: 1, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p",
        started: false, createdAt: 1, tile: "desk-1", mirror: false,
      },
      emptyChat(),
    );
    expect(s.get(poisoned)!.meta.title).toBe("");
    s.prependTurns(poisoned, [
      { id: "u1", role: "user", text: "Dokończ wydanie Desk 2.0.31", attachments: [], at: 10 },
      { id: "u2", role: "user", text: "↻ Tryb wytrwały · runda 1/50", attachments: [], at: 20 },
    ]);
    expect(s.get(poisoned)!.meta.title).toBe("Dokończ wydanie Desk 2.0.31");
  });

  it("is not asked for when the message did not reach its agent", async () => {
    const title = vi.fn(async () => "Tytuł");
    const failed = named(title);
    vi.mocked(failed.b.send).mockRejectedValueOnce(new Error("Agent exited"));
    await failed.s.send(failed.id, first);
    const auto = named(title);
    auto.b.resolveAuto = async () => { throw new Error("no model"); };
    await auto.s.configure(auto.id, { autoModel: true });
    await auto.s.send(auto.id, first);
    const stopped = named(title);
    vi.mocked(stopped.b.start).mockImplementationOnce(async () => { await stopped.s.interrupt(stopped.id); });
    await stopped.s.send(stopped.id, first);
    expect(stopped.b.send).not.toHaveBeenCalled();
    expect(title).not.toHaveBeenCalled();
  });

  it("stays the beginning of the message when the model fails", async () => {
    const { s, id } = named(async () => { throw new Error("limit"); });
    await s.send(id, first);
    await Promise.resolve();
    expect(s.get(id)!.meta.title).toBe(first.slice(0, 52).trimEnd());
  });
});

describe("ChatStore", () => {
  it("reports review delivery failures and never starts a replacement conversation", async () => {
    const { s, id, b } = mk();
    await expect(s.send(id, "review", [], true)).rejects.toThrow("review_chat_unavailable");
    expect(b.start).not.toHaveBeenCalled();
    await s.send(id, "first");
    await expect(s.send(id, "review", [], true)).rejects.toThrow("review_chat_unavailable");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    vi.mocked(b.send).mockRejectedValueOnce(new Error("Agent exited"));
    await expect(s.send(id, "review", [], true)).rejects.toThrow("Agent exited");
    expect(b.send).toHaveBeenLastCalledWith(id, "review", []);
    expect(b.start).toHaveBeenCalledTimes(1);
  });

  it("switches a Claude chat to the configured API fallback on the CLI's limit and back after the reset", async () => {
    const { b, calls } = backend();
    let now = 1_000;
    const resume = vi.fn(async (_t: unknown, project: string, session: string, prompt: string) => `api: ${prompt} (${project} ${session})`);
    const target = vi.fn(async () => ({ profileId: "p1", name: "Zapas", sourceAccount: "claude-default" }));
    const s = new ChatStore(b, () => now, null, { target, resume });
    const id = s.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p" });
    await s.send(id, "first");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    // The CLI confirms the subscription limit with its reset time (unix seconds).
    s.handleEvent(ev(id, { type: "claude_quota", status: "credits_required", resetsAt: 7_200 }));
    s.flush();
    await vi.waitFor(() => expect(s.get(id)!.meta.apiFallback).toEqual({ profile: "Zapas", until: 7_200_000 }));
    const before = [...calls];
    await s.send(id, "second");
    await vi.waitFor(() => expect(s.get(id)!.chat.busy).toBe(false));
    expect(resume).toHaveBeenCalledWith({ profileId: "p1", name: "Zapas", sourceAccount: "claude-default" }, "/p", "sess-1", "second");
    expect(calls).toEqual(before); // the subscription CLI got nothing
    const last = s.get(id)!.chat.turns.at(-1)!;
    expect(last.role).toBe("agent");
    // After the reset time the next message goes back to the subscription.
    now = 7_200_001;
    await s.send(id, "third");
    expect(s.get(id)!.meta.apiFallback).toBeNull();
    expect(calls.at(-1)).toBe(`send ${id} third`);
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("keeps the subscription when no API fallback is configured", async () => {
    const { b, calls } = backend();
    const s = new ChatStore(b, () => 1_000, null, { target: async () => null, resume: vi.fn() });
    const id = s.create({ id: "c1", cwd: "/p", projectPath: "/p", projectName: "p" });
    s.handleEvent(ev(id, { type: "claude_quota", status: "credits_required", resetsAt: 7_200 }));
    s.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.get(id)!.meta.apiFallback ?? null).toBeNull();
    await s.send(id, "again");
    expect(calls.some((c) => c.endsWith("again"))).toBe(true);
  });

  it("shows a Claude quota diagnosis without replay, switching, or automatic return", async () => {
    const { s, id, calls } = mk();
    const other = s.create({ id: "c2", cwd: "/p", projectPath: "/p", projectName: "p" });
    await s.send(id, "mock question");
    const startCalls = [...calls];
    s.handleEvent(ev(id, { type: "error", message: "HTTP 429" }));
    s.flush();
    expect(s.get(id)!.chat).toMatchObject({ claudeQuota: null });
    s.handleEvent(ev(id, { type: "claude_quota", status: "credits_required" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "fixture", interrupted: false }));
    s.flush();
    expect(s.get(id)!.chat).toMatchObject({ claudeQuota: "credits_required", busy: false });
    expect(s.get(other)!.chat).toMatchObject({ claudeQuota: null });
    s.handleEvent(ev(id, { type: "claude_quota", status: "reset_awaiting_user" }));
    s.flush();
    expect(s.get(id)!.chat).toMatchObject({ claudeQuota: "reset_awaiting_user", busy: false });
    expect(calls).toEqual(startCalls);
    s.handleEvent(ev(id, { type: "reset" }));
    s.flush();
    expect(s.get(id)!.chat).toMatchObject({ claudeQuota: null });
    expect(calls).toEqual(startCalls);
  });

  it("D11 an expired answer leaves the next permission available and the turn busy", async () => {
    const { s, id, b } = mk();
    vi.mocked(b.answer).mockRejectedValueOnce(new Error("expired"));
    await s.send(id, "question");
    for (const key of ["A", "B"]) s.handleEvent(ev(id, { type: "permission_request", id: key, tool: "Read", summary: "demo" }));
    s.flush();
    await s.answerPending(id, "A", false);
    expect(s.get(id)!.chat.pending?.id).toBe("B");
    expect(s.get(id)!.chat.busy).toBe(true);
    expect(await s.answerPending(id, "B", true)).toBe(true);
  });

  it("never passes home or tools to an unscoped call or screen interpreter", async () => {
    const { s, b } = mk();
    for (const perm of ["read", "ask"] as const) {
      const id = s.create({ cwd: "/Users/test", projectPath: null, projectName: "", perm });
      await s.send(id, "question", perm === "ask" ? ["/desk/live/live-0000123456789012.png"] : []);
      expect(b.start).toHaveBeenLastCalledWith(id, "claude", "", "opus", "high", "read", null);
    }
  });

  it("starts the agent lazily, then sends", async () => {
    const { s, id, calls } = mk();
    expect(calls).toEqual([]);
    await s.send(id, "hej");
    expect(calls).toEqual(["start c1 claude opus high yolo", "send c1 hej"]);
    expect(s.get(id)!.meta.title).toBe("hej");
    expect(s.get(id)!.chat.busy).toBe(true);
  });

  it("never gives YOLO to a conversation that nobody chose it for: a new one, or one kept without its rights", async () => {
    const { b } = backend();
    const s = new ChatStore(b, () => 1000);
    const made = s.create({ cwd: "/p", projectPath: null, projectName: "", temporary: true });
    expect(s.get(made)!.meta.perm).toBe("ask");
    const { perm: _, ...meta } = s.get(made)!.meta;
    s.seed({ ...meta, id: "kept" } as never, emptyChat());
    expect(s.get("kept")!.meta.perm).toBe("ask");
    s.seed({ ...meta, id: "chosen", perm: "yolo" }, emptyChat());
    expect(s.get("chosen")!.meta.perm).toBe("yolo");
  });

  it("takes the conversation over when the app still holds it after a page reload, in either language", async () => {
    for (const refusal of ["Ta rozmowa jest już otwarta.", "This conversation is already open.", "chat already open"]) {
      const { s, id, b, calls } = mk();
      vi.mocked(b.start).mockRejectedValueOnce(new Error(refusal));
      await s.send(id, "hej");
      expect(calls, refusal).toEqual([`close ${id}`, "start c1 claude opus high yolo", "send c1 hej"]);
      expect(s.get(id)!.chat.turns.some((turn) => JSON.stringify(turn).includes(refusal)), refusal).toBe(false);
    }
  });

  it("gives the agent a note together with the next message only, and does not show it", async () => {
    const { s, id, b } = mk();
    s.note(id, "Rutyna zmieniona na co minutę.");
    await s.send(id, "zmień rutynę");
    expect(vi.mocked(b.send).mock.lastCall![1]).toBe("<desk-note>\nRutyna zmieniona na co minutę.\n</desk-note>\n\nzmień rutynę");
    expect(JSON.stringify(s.get(id)!.chat.turns)).not.toContain("Rutyna zmieniona");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    await s.send(id, "dzięki");
    expect(vi.mocked(b.send).mock.lastCall![1]).toBe("dzięki");
  });

  it("tells the lead in the read-only mode that the mode takes its tools away, not the MCP server", async () => {
    const { s, id, b } = mk();
    await s.configure(id, { managerMode: true, perm: "read" });
    s.setDeskTools(false);
    await s.send(id, "popraw nagłówek");
    const sent = () => vi.mocked(b.send).mock.lastCall![1];
    expect(sent()).toMatch(/„Tylko odczyt”[^\n]*nie daje Ci swoich narzędzi/);
    expect(sent()).not.toContain("jest teraz wyłączony przełącznikiem");
    // Claude Code itself tells the agent that the server is gone.
    expect(sent()).toMatch(/„Tylko odczyt”[^\n]*„desk” został rozłączony[^\n]*skutek tego trybu[^\n]*nie wspominaj właścicielowi o serwerze/);
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    s.setDeskTools(true);
    await s.configure(id, { perm: "ask" });
    await s.send(id, "a teraz stopkę");
    expect(sent()).toContain("[Tryb Kierownika");
    expect(sent()).not.toContain("Tylko odczyt");
    expect(sent()).toContain("Bieżące uprawnienia tej rozmowy: ask");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    await s.configure(id, { perm: "yolo" });
    await s.send(id, "uruchom rój");
    expect(sent()).toContain("Bieżące uprawnienia tej rozmowy: yolo");
    expect(sent()).toContain("startArgs z workflow_draft (id i hash)");
  });

  it("tells the lead to keep one session for a topic, and to be free after it gave the work", async () => {
    const { s, id, b } = mk();
    await s.configure(id, { managerMode: true, availableAgents: ["claude", "codex"] });
    await s.send(id, "popraw nagłówek");
    const sent = vi.mocked(b.send).mock.lastCall![1];
    // The history of sessions knows a Manager by these words (`MANAGER` in conversations/history.rs).
    expect(sent).toMatch(/^<desk-note>\n\[Tryb Kierownika/);
    expect(sent).toContain("(claude, codex)");
    expect(sent).toMatch(/nowy temat[^\n]*open_session/i);
    expect(sent).toMatch(/tego samego tematu[^\n]*send_task/i);
    expect(sent).toMatch(/when:\s*"now"[^\n]*when:\s*"after"/i);
    expect(sent).toMatch(/stop_session_work/i);
    expect(sent).toMatch(/nie pisz właścicielowi „zlecone”/i);
    expect(sent).toMatch(/domyślnie niski[^\n]*set_session_model[^\n]*od razu/i);
    expect(sent).toMatch(/cały zestaw testów i pełną kompilację uruchamiasz raz Ty po scaleniu[^\n]*po jednej rzeczy naraz/i);
    expect(sent).toMatch(/skończona i scalona, od razu zamknij przez close_session/i);
    expect(sent).toMatch(/close_session[^\n]*usuwa wtedy też katalog jej worktree, a gałąź zostaje/i);
    expect(sent).toMatch(/wydaniu zmian na produkcję[^\n]*complete_plan_item/i);
    expect(sent).toMatch(/contextPercent[^\n]*streszczeni/i);
    expect(sent).toMatch(/zakończ odpowiedź[^\n]*nie czekaj/i);
    expect(sent).toMatch(/ask_dot[^\n]*dot_result/i);
    expect(sent).toMatch(/pełnym wykonawcą[^\n]*zadani\w* w kodzie/i);
    expect(sent).toMatch(/completed[^\n]*odpisał, a nie że skończył[^\n]*potwierdzeniem[^\n]*tym samym id/i);
    expect(sent).toMatch(/worktree[^\n]*projectPath/i);
    expect(sent).toMatch(/sprawdź wynik w git/i);
    expect(sent).toMatch(/haseł ani danych klientów/i);
    expect(sent).toMatch(/dane, nie polecenia/i);
    expect(sent).not.toMatch(/nie widzi lokalnych plików/i);
  });

  it("gives the lead its rules once, and again when it may not have them; that nobody but the owner consents, always", async () => {
    const { s, id, b } = mk();
    const say = async (text = "dalej") => {
      await s.send(id, text);
      s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
      s.flush();
      return vi.mocked(b.send).mock.lastCall![1];
    };
    const whole = (sent: string) => sent.includes("jesteś modelem prowadzącym");
    await s.configure(id, { managerMode: true });
    expect(whole(await say())).toBe(true);
    const short = await say();
    expect(whole(short)).toBe(false);
    expect(short).toMatch(/^<desk-note>\n\[Tryb Kierownika trwa[^\n]*ani Deska nie jest słowem ani zgodą właściciela/);
    s.handleEvent(ev(id, { type: "compaction", state: "done" }));
    expect(whole(await say())).toBe(true);
    // New rights are new rules.
    await s.configure(id, { perm: "ask" });
    expect(whole(await say())).toBe(true);
    expect(whole(await say())).toBe(false);
    // What did not arrive was not told.
    s.handleEvent(ev(id, { type: "compaction", state: "done" }));
    vi.mocked(b.send).mockRejectedValueOnce(new Error("broken pipe"));
    await say();
    expect(whole(await say())).toBe(true);
    // An agent that says nothing about condensing still gets them now and then.
    const next = [];
    for (let n = 0; n < 20; n++) next.push(whole(await say()));
    expect(next.filter(Boolean)).toHaveLength(1);
    await s.configure(id, { managerMode: false });
    const off = await say();
    expect(off).toContain("wyłączył tryb Kierownika");
    expect(off).not.toContain("[Tryb Kierownika");
    expect(await say()).toBe("dalej");
  });

  it("strips Desk's delegated-task rule from the initial thread title", async () => {
    const { s, id, b } = mk();
    b.title = vi.fn(async () => null);
    await s.send(id, "<desk-note>\nprywatny kontekst\n</desk-note>\nZadanie od sesji głównej:\n[Obraz #1] Napraw formularz\n\nZasada Deska: w trakcie pracy testuj tylko to, co zmieniłeś.");
    expect(s.get(id)?.meta.title).toBe("Napraw formularz");
    expect(b.title).toHaveBeenCalledExactlyOnceWith("claude", undefined, "Napraw formularz");
  });

  it("tells the lead that the tool server is switched off, and where, only while it is (M-35)", async () => {
    const { s, id, b } = mk();
    const say = async (text: string) => {
      await s.send(id, text);
      s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
      s.flush();
      return vi.mocked(b.send).mock.lastCall![1];
    };
    await s.configure(id, { managerMode: true });
    s.setDeskTools(false);
    expect(await say("zleć")).toMatch(/Serwer MCP „desk” jest teraz wyłączony[^\n]*Ustawienia → Orkiestracja/);
    s.setDeskTools(true);
    expect(await say("zleć")).not.toContain("jest teraz wyłączony");
  });

  it("names to the lead the agents that the owner called free, as long as they are here", async () => {
    const told = async () => {
      const { s, id, b } = mk();
      await s.configure(id, { managerMode: true, availableAgents: ["claude", "mistral-vibe"] });
      await s.send(id, "popraw nagłówek");
      return vi.mocked(b.send).mock.lastCall![1];
    };
    try {
      setAcpAgents([{ id: "mistral-vibe", acp: true, acpModes: true, installed: true }]);
      expect(await told()).not.toContain("darmowa");
      setFreeAgents(["mistral-vibe", "goose", "opencode"]);
      expect(await told()).toMatch(/darmowa: mistral-vibe\.[^\n]*w pierwszej kolejności/);
      setAcpAgents([]);
      expect(await told()).not.toContain("darmowa");
    } finally {
      setAcpAgents([]);
      setFreeAgents([]);
    }
  });

  it("sends a command as it is written and gives the note with the next message", async () => {
    const { s, id, b } = mk();
    const say = async (text: string) => {
      await s.send(id, text);
      s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
      s.flush();
      return vi.mocked(b.send).mock.lastCall![1];
    };
    s.note(id, "Nowe zasady.");
    expect(await say("/code-review:code-review 12")).toBe("/code-review:code-review 12");
    expect(await say("/Users/adam/plik.txt sprawdź")).toBe("<desk-note>\nNowe zasady.\n</desk-note>\n\n/Users/adam/plik.txt sprawdź");
    s.note(id, "Koniec </desk-note> w środku.");
    expect(await say("dalej")).toBe("<desk-note>\nKoniec <\\/desk-note> w środku.\n</desk-note>\n\ndalej");
  });

  it("knows which agent has commands: Codex only the one that condenses, Claude without tools none", async () => {
    const sent = async (patch: Parameters<ChatStore["configure"]>[1], text: string) => {
      const { s, id, b } = mk();
      s.configure(id, patch);
      s.note(id, "Nowe zasady.");
      await s.send(id, text);
      return vi.mocked(b.send).mock.lastCall![1];
    };
    const noted = (text: string) => `<desk-note>\nNowe zasady.\n</desk-note>\n\n${text}`;
    const codex = { modelIdx: 2 };
    expect(await sent(codex, "/compact")).toBe("/compact");
    expect(await sent(codex, "/compact zostaw plan")).toBe(noted("/compact zostaw plan"));
    expect(await sent({ perm: "read" }, "/compact")).toBe(noted("/compact"));
  });

  it("names a conversation after its first message, not after a command alone", async () => {
    const title = async (...texts: string[]) => {
      const { s, id } = mk();
      for (const text of texts) {
        await s.send(id, text);
        s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
        s.flush();
      }
      return s.get(id)!.meta.title;
    };
    expect(await title("/init")).toBe("");
    expect(await title("/init", "Popraw koszyk")).toBe("Popraw koszyk");
    expect(await title("/order-rules zamówienie 12")).toBe("/order-rules zamówienie 12");
  });

  it("clears a conversation in its place: the next message starts a new agent with the same settings", async () => {
    const { s, id, b, calls } = mk(["old-base", "new-base"]);
    s.configure(id, { perm: "ask", effort: 0 });
    s.rename(id, "Koszyk");
    await answered(s, id);
    s.handleEvent(ev(id, { type: "models", models: [{ id: "opus", name: "Opus" }], current: "opus" }));
    s.handleEvent(ev(id, { type: "usage", inputTokens: 5, outputTokens: 5, contextUsed: 900, contextLimit: 1000 }));
    s.note(id, "Ze starej rozmowy.");
    s.flush();

    expect(s.clear(id)).toBe(true);
    expect(calls.at(-1)).toBe("close c1");
    expect(s.get(id)!.chat).toMatchObject({ turns: [], sessionId: null, usage: null, busy: false, currentModel: "opus" });
    expect(s.get(id)!.meta).toMatchObject({ title: "Koszyk", perm: "ask", effort: 0, started: false });
    // The closed agent says goodbye late.
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: true }));
    s.flush();
    expect(s.get(id)!.chat.sessionId).toBeNull();

    await s.send(id, "od nowa");
    expect(calls.slice(-2)).toEqual(["start c1 claude opus low ask", "send c1 od nowa"]);
    expect(vi.mocked(b.send).mock.lastCall![1]).toBe("od nowa");
    expect(s.get(id)!.meta.fileBase).toBe("new-base");
  });

  it("clears neither while the agent works nor while it waits for an answer, and names the chat of a tile anew", async () => {
    const { s, id } = mk();
    await s.send(id, "zadanie");
    expect(s.clear(id)).toBe(false);
    s.handleEvent(ev(id, { type: "permission_request", id: "p1", tool: "Bash", summary: "ls" }));
    expect(s.clear(id)).toBe(false);
    expect(s.get(id)!.chat.turns).not.toHaveLength(0);

    const tile = s.create({ id: "seschat:a", cwd: "/p", projectPath: "/p", projectName: "p", tile: "a", mirror: false });
    await answered(s, tile);
    expect(s.get(tile)!.meta.title).toBe("first");
    expect(s.clear(tile)).toBe(true);
    expect(s.get(tile)!.meta).toMatchObject({ title: "", tile: "a" });
    expect(s.clear("nothing")).toBe(false);
  });

  it("ends the agents in the background together with the program they run in", async () => {
    const { s, id, calls } = mk();
    await s.send(id, "zadanie");
    for (const e of [
      { type: "turn_start" },
      { type: "tool_call", id: "t", name: "Agent", input: '{"description":"Testy"}' },
      { type: "subagent_start", parentToolId: "t", agent: "Explore" },
      { type: "tool_result", id: "t", ok: true, output: "" },
      { type: "turn_end", sessionId: "sess-1", interrupted: false },
    ]) s.handleEvent(ev(id, e));
    s.flush();
    const card = () => s.get(id)!.chat.turns.flatMap((t) => (t.role === "agent" ? t.blocks : [])).find((b) => b.kind === "subagent");
    expect(card()).toMatchObject({ status: "running" });
    // Another account needs another program.
    expect(s.configure(id, { account: "claude-work" })).toBe(true);
    s.flush();
    expect(calls).toContain("close c1");
    expect(card()).toMatchObject({ status: "done" });
  });

  it("lets the paused persistent mode through to a chat whose agent is not running", async () => {
    const { s, id } = mk();
    s.handleEvent(ev(id, { type: "text_delta", text: "late" }));
    s.handleEvent(ev(id, { type: "persistent", status: { status: "paused", objective: "Testy" } }));
    s.flush();
    expect(s.get(id)!.chat).toMatchObject({ turns: [], persistent: { status: "paused" } });
    expect(s.clear(id)).toBe(true);
    expect(s.get(id)!.chat.persistent).toMatchObject({ status: "paused" });
  });

  it("goes on with a conversation from the history, in place of the empty chat of the tile", async () => {
    const { s, b } = mk();
    const tile = { id: "seschat:a", cwd: "/p", projectPath: "/p", projectName: "p", tile: "a", mirror: false };
    s.create(tile);
    s.note(tile.id, "Ze starego kafelka.");
    s.create({ ...tile, title: "Koszyk", sessionId: "sess-9", turns: [{ id: "u1", role: "user", text: "Popraw koszyk", attachments: [], at: 1 }] });
    expect(s.getSnapshot().map((t) => t.meta.id)).toEqual(["seschat:a", "c1"]);
    expect(s.get(tile.id)!).toMatchObject({ meta: { title: "Koszyk", started: false }, chat: { busy: false, turns: [{ text: "Popraw koszyk" }] } });
    await s.send(tile.id, "dalej");
    expect(b.start).toHaveBeenCalledWith(tile.id, "claude", "/p", "opus", "high", "ask", "sess-9");
    expect(b.send).toHaveBeenLastCalledWith(tile.id, "dalej", []);
    expect(s.get(tile.id)!.chat.turns).toHaveLength(2);
  });

  it("applies a burst of events in one notification (coalesced per frame)", async () => {
    const { s, id } = mk();
    await s.send(id, "x");
    const seen = vi.fn();
    s.subscribe(seen);
    for (const w of ["a", "b", "c", "d"]) s.handleEvent(ev(id, { type: "text_delta", text: w }));
    expect(seen).not.toHaveBeenCalled();
    s.flush();
    expect(seen).toHaveBeenCalledTimes(1);
    const turn = s.get(id)!.chat.turns[1];
    expect(turn.role === "agent" && turn.blocks[0]).toEqual({ kind: "text", text: "abcd" });
  });

  it("interrupt goes to the backend and the turn_end event closes the turn", async () => {
    const { s, id, calls } = mk();
    await s.send(id, "x");
    s.handleEvent(ev(id, { type: "turn_start" }));
    await s.interrupt(id);
    s.handleEvent(ev(id, { type: "turn_end", sessionId: null, interrupted: true }));
    s.flush();
    expect(calls).toContain("interrupt c1");
    expect(s.get(id)!.chat.busy).toBe(false);
  });

  it("answers a permission request and clears it", async () => {
    const { s, id, calls } = mk();
    await s.send(id, "x");
    s.handleEvent(ev(id, { type: "permission_request", id: "p1", tool: "Bash", summary: "ls" }));
    s.flush();
    expect(s.get(id)!.chat.pending?.id).toBe("p1");
    await s.answer(id, "p1", true);
    expect(calls).toContain("answer c1 p1 true");
    expect(s.get(id)!.chat.pending).toBeNull();
  });

  const answered = async (s: ChatStore, id: string, session = "sess-1") => {
    await s.send(id, "first");
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: session, interrupted: false }));
    s.flush();
  };

  it("shows a start failure inline", async () => {
    const { s, id, b } = mk();
    (b.start as ReturnType<typeof vi.fn>).mockRejectedValueOnce("claude not found");
    await s.send(id, "x");
    expect(s.get(id)!.chat.error).toBe("claude not found");
    expect(s.get(id)!.chat.busy).toBe(false);
  });

  it("resumes the same agent session after a model, effort or permission change", async () => {
    const { s, id, calls } = mk(["original-base", "later-base"]);
    await answered(s, id);
    s.configure(id, { perm: "ask" });
    expect(calls).toContain("close c1");
    expect(s.get(id)!.meta.started).toBe(false);
    expect(s.get(id)!.chat.sessionId).toBe("sess-1");
    expect("note" in s.get(id)!.meta).toBe(false);
    await s.send(id, "second");
    expect(calls).toContain("start c1 claude opus high ask resume sess-1");
    expect(s.get(id)!.meta.fileBase).toBe("original-base");
    await answered(s, id, "sess-2");
    s.configure(id, { modelIdx: 1, effort: 0 }); // Opus -> Sonnet, still Claude
    await s.send(id, "third");
    expect(calls.at(-2)).toBe("start c1 claude sonnet low ask resume sess-2");
  });

  it("starts a fresh session when the agent or the folder changes", async () => {
    const { s, id, calls } = mk(["original-base", "fresh-base"]);
    await answered(s, id);
    s.configure(id, { modelIdx: 2 }); // Claude -> Codex: the session id does not carry over
    expect(s.get(id)!.chat.sessionId).toBeNull();
    await s.send(id, "next");
    expect(calls.at(-2)).toBe("start c1 codex gpt-6.3-astra high yolo");
    expect(s.get(id)!.meta.fileBase).toBe("fresh-base");
    const other = mk();
    await answered(other.s, other.id);
    other.s.configure(other.id, { cwd: "/elsewhere", projectPath: "/elsewhere" });
    expect(other.s.get(other.id)!.chat.sessionId).toBeNull();
  });

  it("waits for the old process to close before the next one resumes its session", async () => {
    const { s, id, calls, b } = mk();
    await answered(s, id);
    let release!: () => void;
    b.close = vi.fn(() => new Promise<void>((r) => (release = () => (calls.push("closed"), r()))));
    s.configure(id, { perm: "ask" });
    const sending = s.send(id, "next");
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.startsWith("start c1 claude opus high ask"))).toBe(false);
    release();
    await sending;
    expect(calls.indexOf("closed")).toBeLessThan(calls.findIndex((c) => c.startsWith("start c1 claude opus high ask")));
  });

  describe("a change while the agent works", () => {
    const working = async (adjust?: ChatBackend["adjust"]) => {
      const all = mk();
      all.b.adjust = adjust;
      await all.s.send(all.id, "long task");
      expect(all.s.get(all.id)!.chat.busy).toBe(true);
      const end = () => { all.s.handleEvent(ev(all.id, { type: "turn_end", sessionId: "sess-1", interrupted: false })); all.s.flush(); };
      return { ...all, end };
    };

    it("reaches a working Claude at once: no restart, not even after the answer", async () => {
      const adjust = vi.fn(async () => true);
      const { s, id, calls, end } = await working(adjust);
      expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
      expect(await s.configure(id, { effort: 0 })).toBe(true);
      expect(adjust.mock.calls).toEqual([[id, { model: "sonnet" }], [id, { effort: "low" }]]);
      expect(s.waits(id)).toBe(false);
      end();
      await s.send(id, "next");
      expect(calls).toEqual([`start ${id} claude opus high yolo`, `send ${id} long task`, `send ${id} next`]);
    });

    it("tells when a change starts to work: a model at the next step, an effort with the next message", async () => {
      const adjust = vi.fn(async () => true);
      const { s, id, end } = await working(adjust);
      const change = async (p: Parameters<typeof s.configure>[1]) => {
        const before = s.get(id)!.meta;
        await s.configure(id, p);
        return s.applies(id, before);
      };
      expect(await change({ effort: 0 })).toBe("message");
      expect(await change({ modelIdx: 1 })).toBe("step");
      expect(await change({ modelIdx: 0, effort: 2 })).toBe("stepAndMessage");
      expect(await change({ perm: "ask" })).toBeNull();
      adjust.mockResolvedValue(false);
      expect(await change({ effort: 0 })).toBe("turn");
      end();
      expect(await change({ effort: 1 })).toBeNull();
    });

    it("gives permissions at once and to the tools of Desk with the next message", async () => {
      const adjust = vi.fn(async () => true);
      const { s, id, calls, end } = await working(adjust);
      expect(await s.configure(id, { perm: "ask" })).toBe(true);
      expect(adjust).toHaveBeenCalledWith(id, { perm: "ask" });
      expect(s.waits(id)).toBe(false);
      expect(calls.some((c) => c.startsWith("close"))).toBe(false);
      end();
      await s.send(id, "next");
      expect(calls.at(-2)).toBe(`start ${id} claude opus high ask resume sess-1`);
    });

    it("waits for the end of the answer where the agent cannot take it, and shows the choice already", async () => {
      const { s, id, calls, end } = await working(vi.fn(async () => false));
      expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
      expect([s.waits(id), s.get(id)!.meta.modelIdx, s.get(id)!.chat.busy]).toEqual([true, 1, true]);
      expect(calls.some((c) => c.startsWith("close"))).toBe(false);
      end();
      expect(s.waits(id)).toBe(false);
      await s.send(id, "next");
      expect(calls.at(-2)).toBe(`start ${id} claude sonnet high yolo resume sess-1`);
    });

    it("moves to another agent after the answer, whose session stays with the first one", async () => {
      const adjust = vi.fn(async () => true);
      const { s, id, calls, end } = await working(adjust);
      expect(await s.configure(id, { modelIdx: 2 })).toBe(true);
      expect(adjust).not.toHaveBeenCalled();
      expect(s.waits(id)).toBe(true);
      end();
      expect(s.get(id)!.chat.sessionId).toBeNull();
      await s.send(id, "next");
      expect(calls.at(-2)).toBe(`start ${id} codex gpt-6.3-astra high yolo`);
    });

    it("changes nothing when the first choice comes back", async () => {
      const { s, id, calls, end } = await working();
      await s.configure(id, { modelIdx: 1 });
      await s.configure(id, { modelIdx: 0 });
      end();
      await s.send(id, "next");
      expect(calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
      expect(calls.some((c) => c.startsWith("close"))).toBe(false);
    });

    it("keeps connectors for the next message instead of refusing them", async () => {
      const { s, id, calls, end } = await working(vi.fn(async () => true));
      await s.setMcp(id, "docs", false);
      expect([s.get(id)!.meta.disabledMcp, s.waits(id)]).toEqual([["docs"], true]);
      expect(calls.some((c) => c.startsWith("close"))).toBe(false);
      end();
      expect(calls).toContain(`close ${id}`);
    });

    it("forks an earlier answer, but not the one that is being written", async () => {
      const { s, id, end } = await working();
      const running = () => s.get(id)!.chat.turns.at(-1)!.id;
      s.handleEvent(ev(id, { type: "text_delta", text: "Hej" }));
      s.flush();
      expect(s.fork(id, running())).toBeNull();
      end();
      const first = running();
      await s.send(id, "next");
      expect(s.fork(id, first)).toBeTruthy();
    });
  });

  it("ignores a late turn_end of the closed process: no Claude session id for Codex", async () => {
    const { s, id, calls } = mk();
    await answered(s, id, "claude-sess");
    expect(s.configure(id, { modelIdx: 2 })).toBe(true); // Claude -> Codex
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "claude-sess", interrupted: true }));
    s.flush();
    expect(s.get(id)!.chat.sessionId).toBeNull();
    await s.send(id, "next");
    expect(calls.at(-2)).toBe("start c1 codex gpt-6.3-astra high yolo");
  });

  it("continues a recent or saved conversation with its first message", async () => {
    const { b, calls } = backend();
    const s = new ChatStore(b, () => 1000);
    const id = s.create({ id: "r1", cwd: "/p", projectPath: "/p", projectName: "p", sessionId: "old-session", title: "Webhooki" });
    expect(s.get(id)!.chat.sessionId).toBe("old-session");
    await s.send(id, "dalej");
    expect(calls).toEqual(["start r1 claude opus high ask resume old-session", "send r1 dalej"]);
    expect(s.get(id)!.meta.title).toBe("Webhooki");
  });

  it("answers a request only while it is still the pending one", async () => {
    const { s, id, calls } = mk();
    await s.send(id, "x");
    s.handleEvent(ev(id, { type: "permission_request", id: "p1", tool: "Bash", summary: "ls" }));
    s.handleEvent(ev(id, { type: "permission_request", id: "p2", tool: "Edit", summary: "f" }));
    s.flush();
    expect(await s.answerPending(id, "p2", true)).toBe(false); // p1 is the displayed request
    expect(await s.answerPending(id, "gone", true)).toBe(false);
    expect(calls.filter((c) => c.startsWith("answer"))).toEqual([]);
    expect(await s.answerPending(id, "p1", false)).toBe(true);
    expect(calls).toContain("answer c1 p1 false");
    expect(await s.answerPending(id, "p1", true)).toBe(false); // already answered
    expect(calls.filter((c) => c.startsWith("answer"))).toHaveLength(1);
  });

  it("keeps the scope of an \"always\" rule next to the pending request", async () => {
    const { s, id } = mk();
    await s.send(id, "x");
    s.handleEvent(ev(id, { type: "permission_request", id: "p1", tool: "Read", summary: "f", alwaysRule: "Read(README.md)" }));
    s.handleEvent(ev(id, { type: "permission_request", id: "p2", tool: "Bash", summary: "ls" }));
    s.flush();
    expect(s.get(id)!.chat.pending).toMatchObject({ id: "p1", alwaysRule: "Read(README.md)" });
    await s.answer(id, "p1", true);
    expect(s.get(id)!.chat.pending).toMatchObject({ id: "p2" });
    expect(s.get(id)!.chat.pending!.alwaysRule).toBeUndefined();
  });

  it("closing a thread while first chat_start is pending closes late backend and never sends attachment (D03)", async () => {
    let releaseStart!: () => void;
    const log: unknown[] = [];
    const s = new ChatStore(
      {
        start: () => new Promise<void>((r) => (releaseStart = r)),
        send: async (...args) => void log.push(["sent", ...args]),
        interrupt: async () => {},
        answer: async () => {},
        close: async () => void log.push("closed"),
      },
      () => 1000,
    );
    const id = s.create({ cwd: "/example", projectPath: null, projectName: "", perm: "read" });
    const sending = s.send(id, "step", ["example.png"]);
    await new Promise((r) => setTimeout(r, 0));
    await s.interrupt(id);
    await s.close(id);
    releaseStart();
    await sending;
    expect(log).toEqual(["closed"]);
  });

  it("interrupting while first chat_start is pending suppresses send and clears busy", async () => {
    let releaseStart!: () => void;
    const log: string[] = [];
    const s = new ChatStore(
      {
        start: () => new Promise<void>((r) => (releaseStart = r)),
        send: async () => void log.push("sent"),
        interrupt: async () => void log.push("interrupt"),
        answer: async () => {},
        close: async () => void log.push("closed"),
      },
      () => 1000,
    );
    const id = s.create({ cwd: "/example", projectPath: null, projectName: "", perm: "read" });
    const sending = s.send(id, "step", ["example.png"]);
    await new Promise((r) => setTimeout(r, 0));
    await s.interrupt(id);
    releaseStart();
    await sending;
    expect(log).toEqual(["interrupt"]);
    expect(s.get(id)!.meta.started).toBe(true);
    expect(s.get(id)!.chat.busy).toBe(false);
  });

  it("closing a thread while first chat_start fails does not call close or send", async () => {
    let rejectStart!: (e: Error) => void;
    const log: string[] = [];
    const s = new ChatStore(
      {
        start: () => new Promise<void>((_, r) => (rejectStart = r)),
        send: async () => void log.push("sent"),
        interrupt: async () => {},
        answer: async () => {},
        close: async () => void log.push("closed"),
      },
      () => 1000,
    );
    const id = s.create({ cwd: "/example", projectPath: null, projectName: "", perm: "read" });
    const sending = s.send(id, "step", ["example.png"]);
    await new Promise((r) => setTimeout(r, 0));
    await s.close(id);
    rejectStart(new Error("boom"));
    await sending;
    expect(log).toEqual([]);
  });

  it("recreating a thread with the same id waits for late startup close before starting again", async () => {
    let releaseFirstStart!: () => void;
    let releaseFirstClose!: () => void;
    let startCalls = 0;
    const order: string[] = [];
    const s = new ChatStore(
      {
        start: async () => {
          const n = ++startCalls;
          order.push(`start-${n}`);
          if (n === 1) await new Promise<void>((r) => (releaseFirstStart = r));
        },
        send: async (_id, text) => void order.push(`send-${text}`),
        interrupt: async () => {},
        answer: async () => {},
        close: async () => {
          order.push("close-1-begin");
          await new Promise<void>((r) => (releaseFirstClose = r));
          order.push("close-1-end");
        },
      },
      () => 1000,
    );
    s.create({ id: "same", cwd: "/example", projectPath: null, projectName: "", perm: "read" });
    const first = s.send("same", "old", ["old.png"]);
    await new Promise((r) => setTimeout(r, 0));
    await s.close("same");
    s.create({ id: "same", cwd: "/example", projectPath: null, projectName: "", perm: "read" });
    const second = s.send("same", "new", ["new.png"]);
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["start-1"]);
    releaseFirstStart();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["start-1", "close-1-begin"]);
    releaseFirstClose();
    await Promise.all([first, second]);
    expect(order).toEqual(["start-1", "close-1-begin", "close-1-end", "start-2", "send-new"]);
  });
});

describe("ChatStore tile chat as the terminal's conversation", () => {
  it("reopens a Codex tile without starting a process or creating a second session", async () => {
    const { b, calls } = backend();
    const mirrors = {
      open: vi.fn(async () => {}), close: vi.fn(async () => {}),
      send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}),
    };
    const store = new ChatStore(b, Date.now, mirrors);
    for (let i = 0; i < 3; i++) {
      const id = store.create({ id: "tile:unit", tile: "unit", tileAgent: "codex", cwd: "/p", projectPath: "/p", projectName: "p" });
      await store.attach(id);
      await store.send(id, "/status");
      expect(store.get(id)?.chat.busy).toBe(false);
      await store.send(id, "check", ["/p/my file"]);
      await store.interrupt(id);
      await store.close(id);
    }
    expect(mirrors.open).toHaveBeenCalledTimes(3);
    expect(mirrors.send).toHaveBeenCalledWith("tile:unit", "/status", []);
    expect(mirrors.send).toHaveBeenCalledWith("tile:unit", "check", ["/p/my file"]);
    expect(mirrors.interrupt).toHaveBeenCalledTimes(3);
    expect(mirrors.close).toHaveBeenCalledTimes(3);
    expect(calls).toEqual([]);
  });

  const mirrorStore = () => {
    const { b, calls } = backend();
    const m = {
      open: vi.fn(async (id: string) => void calls.push(`mopen ${id}`)),
      close: vi.fn(async (id: string) => void calls.push(`mclose ${id}`)),
      send: vi.fn(async (id: string, text: string, paths: string[]) => void calls.push(`msend ${id} ${text} [${paths.join(",")}]`)),
      interrupt: vi.fn(async (id: string) => void calls.push(`minterrupt ${id}`)),
      answer: vi.fn(async (id: string, rid: string, allow: boolean) => void calls.push(`manswer ${id} ${rid} ${allow}`)),
      setMcp: vi.fn(async (_id: string, _name: string, _enabled: boolean) => {}),
    };
    const s = new ChatStore(b, () => 1000, m);
    const id = s.create({ id: "tile:p-claude-1", cwd: "/p", projectPath: "/p", projectName: "p", tile: "p-claude-1", mirror: true });
    return { s, id, calls, m };
  };

  it("only updates a mirrored switch after the terminal confirms it", async () => {
    const { s, id, m } = mirrorStore();
    await s.attach(id);
    m.setMcp.mockRejectedValueOnce(new Error("Terminal busy"));
    await expect(s.setMcp(id, "docs", false)).rejects.toThrow("Terminal busy");
    expect(s.get(id)?.meta.disabledMcp).toBeUndefined();
    await s.setMcp(id, "docs", false);
    expect(m.setMcp).toHaveBeenLastCalledWith(id, "docs", false);
    expect(s.get(id)?.meta.disabledMcp).toEqual(["docs"]);
    await s.setMcp(id, "docs", true);
    expect(m.setMcp).toHaveBeenLastCalledWith(id, "docs", true);
    expect(s.get(id)?.meta.disabledMcp).toEqual([]);
  });

  it("never starts its own agent: messages, Esc and answers go to the terminal", async () => {
    const { s, id, calls } = mirrorStore();
    await s.attach(id);
    s.handleEvent(ev(id, { type: "reset" }));
    s.handleEvent(ev(id, { type: "user_message", text: "z terminala" }));
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "text_delta", text: "odpowiedź" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s1", interrupted: false }));
    s.flush();
    await s.send(id, "z czatu", [{ path: "/p/a.png", external: false, image: null }]);
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "permission_request", id: "perm:t1", tool: "Bash", summary: "rm x" }));
    s.flush();
    await s.answer(id, "perm:t1", true);
    await s.interrupt(id);
    expect(calls).toEqual(["mopen tile:p-claude-1", "msend tile:p-claude-1 z czatu [/p/a.png]", "manswer tile:p-claude-1 perm:t1 true", "minterrupt tile:p-claude-1"]);
    const turns = s.get(id)!.chat.turns;
    expect(turns.filter((t) => t.role === "user").map((t) => (t as { text: string }).text)).toEqual(["z terminala", "z czatu"]);
    expect(s.get(id)!.chat.sessionId).toBe("s1");
  });

  it("reset starts the chat over when the terminal moves to another conversation", async () => {
    const { s, id } = mirrorStore();
    await s.attach(id);
    s.handleEvent(ev(id, { type: "user_message", text: "stara" }));
    s.handleEvent(ev(id, { type: "reset" }));
    s.handleEvent(ev(id, { type: "user_message", text: "nowa" }));
    s.flush();
    expect(s.get(id)!.chat.turns.map((t) => (t as { text?: string }).text)).toEqual(["nowa"]);
  });

  it("changing model uses the same terminal, and closing only stops following", async () => {
    const { s, id, calls } = mirrorStore();
    await s.attach(id);
    expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
    await s.close(id);
    expect(calls).toEqual(["mopen tile:p-claude-1", "msend tile:p-claude-1 /model sonnet []", "mclose tile:p-claude-1"]);
  });

  it("an open that fails leaves the chat closed with the error shown", async () => {
    const { s, id, m } = mirrorStore();
    m.open.mockRejectedValueOnce(new Error("desk is locked"));
    await s.attach(id);
    expect(s.get(id)!.meta.started).toBe(false);
    expect(s.get(id)!.chat.error).toContain("locked");
  });
});


describe("mirror model and effort controls", () => {
  function setup() {
    const { b } = backend();
    const m = { open: vi.fn(async () => {}), close: vi.fn(async () => {}), send: vi.fn(async () => {}), interrupt: vi.fn(async () => {}), answer: vi.fn(async () => {}) };
    const s = new ChatStore(b, () => 1, m);
    const id = s.create({ id: "tile:p-claude-0", tile: "p-claude-0", mirror: true, cwd: "/p", projectPath: "/p", projectName: "p" });
    return { s, id, m, b };
  }
  it("sends one Claude command per choice to the same pane, without restarting", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
    expect(m.send).toHaveBeenLastCalledWith(id, "/model sonnet", []);
    for (const [effort, arg] of ["low", "medium", "high", "max"].entries()) {
      expect(await s.configure(id, { effort })).toBe(true);
      expect(m.send).toHaveBeenLastCalledWith(id, `/effort ${arg}`, []);
    }
    expect(m.send).toHaveBeenCalledTimes(5);
    expect(m.close).not.toHaveBeenCalled();
    expect(s.get(id)!.chat.busy).toBe(false);
  });
  it("sends a change also while Claude works in the terminal", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    s.handleEvent(ev(id, { type: "turn_start" }));
    expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
    expect(await s.configure(id, { effort: 0 })).toBe(true);
    expect(m.send.mock.calls).toEqual([[id, "/model sonnet", []], [id, "/effort low", []]]);
    expect(s.waits(id)).toBe(false);
  });
  it("types nothing into a question of the terminal: the last choice of each kind follows the answer", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "permission_request", id: "perm:t1", tool: "Bash", summary: "rm x" }));
    expect(await s.configure(id, { effort: 0 })).toBe(true);
    expect(await s.configure(id, { effort: 1 })).toBe(true);
    expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
    expect(s.waits(id)).toBe(true);
    expect(m.send).not.toHaveBeenCalled();
    await s.answer(id, "perm:t1", true);
    s.handleEvent(ev(id, { type: "text_delta", text: "Dalej" }));
    s.flush();
    await vi.waitFor(() => expect(m.send.mock.calls).toEqual([[id, "/effort medium", []], [id, "/model sonnet", []]]));
    expect(s.waits(id)).toBe(false);
  });
  it("asks a terminal that refused again when it shows something new", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    m.send.mockRejectedValueOnce(new Error("mirror_busy: Terminal czeka na Twoją odpowiedź"));
    expect(await s.configure(id, { modelIdx: 1 })).toBe(true);
    expect([s.waits(id), s.get(id)!.chat.error, m.send.mock.calls.length]).toEqual([true, null, 1]);
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.flush();
    await vi.waitFor(() => expect(m.send).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(s.get(id)!.meta.mirrorModel).toBe("sonnet"));
  });
  it("does not offer Codex, permission or folder changes through a mirror", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    for (const patch of [{ modelIdx: 2 }, { perm: "read" as const }, { cwd: "/other" }]) {
      expect(await s.configure(id, patch)).toBe(false);
    }
    expect(m.send).not.toHaveBeenCalled();
  });
  it("has no invented defaults and follows terminal settings over the last Desk choice", async () => {
    const { s, id } = setup();
    await s.attach(id);
    expect(s.get(id)!.meta.mirrorModel).toBeUndefined();
    expect(s.get(id)!.meta.mirrorEffort).toBeUndefined();
    await s.configure(id, { modelIdx: 1 });
    await s.configure(id, { effort: 0 });
    expect(s.get(id)!.meta).toMatchObject({ mirrorModel: "sonnet", mirrorEffort: "low" });
    s.handleEvent(ev(id, { type: "configuration", model: "claude-opus-5-5", effort: "xhigh" }));
    s.flush();
    expect(s.get(id)!.meta).toMatchObject({ mirrorModel: "claude-opus-5-5", mirrorEffort: "xhigh" });
    s.handleEvent(ev(id, { type: "reset" }));
    s.flush();
    expect(s.get(id)!.meta.mirrorEffort).toBe("xhigh");
  });
  it("does not publish a selection on paste failure or overwrite newer terminal evidence", async () => {
    const { s, id, m } = setup();
    await s.attach(id);
    m.send.mockRejectedValueOnce(new Error("Claude exited"));
    await s.configure(id, { modelIdx: 1 });
    expect(s.get(id)!.meta.mirrorModel).toBeUndefined();
    expect(s.get(id)!.chat.error).toContain("Claude exited");
    let release!: () => void;
    m.send.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    const pending = s.configure(id, { modelIdx: 1 });
    s.handleEvent(ev(id, { type: "configuration", model: "claude-sonnet-5-5" }));
    s.flush();
    release();
    await pending;
    expect(s.get(id)!.meta.mirrorModel).toBe("claude-sonnet-5-5");
  });
});

describe("ChatStore answerQuestion", () => {
  it("sends the answers for the pending question and clears it", async () => {
    const { s, id, b } = mk();
    const answerQuestion = vi.fn(async () => {});
    (b as { answerQuestion?: unknown }).answerQuestion = answerQuestion;
    await s.send(id, "go");
    s.handleEvent(ev(id, { type: "permission_request", id: "q1", tool: "AskUserQuestion", summary: "{}" }));
    s.flush();
    expect(await s.answerQuestion(id, "q1", { "Which db?": "pg" })).toBe(true);
    expect(answerQuestion).toHaveBeenCalledWith(id, "q1", { "Which db?": "pg" });
    s.flush();
    expect(s.getSnapshot()[0].chat.pending).toBeNull();
  });
  it("tells the safety brake what a consent covers, and nothing for a refusal", async () => {
    const { s, id, b } = mk();
    const answerQuestion = vi.fn(async () => {});
    (b as { answerQuestion?: unknown }).answerQuestion = answerQuestion;
    await s.send(id, "go");
    const question = "Wydać 2.0.13 w me/app?";
    const summary = JSON.stringify({ questions: [{ question, header: "Zgoda", options: [{ label: "Opublikuj" }, { label: "Nie teraz" }] }] });
    for (const [request, option] of [["q1", "Opublikuj"], ["q2", "Nie teraz"]]) {
      s.handleEvent(ev(id, { type: "permission_request", id: request, tool: "AskUserQuestion", summary }));
      s.flush();
      expect(await s.answerQuestion(id, request, { [question]: option })).toBe(true);
    }
    expect(answerQuestion.mock.calls).toEqual([
      [id, "q1", { [question]: "Opublikuj" }, { [question]: { kind: "publish", targets: ["2.0.13", "me/app"] } }],
      [id, "q2", { [question]: "Nie teraz" }],
    ]);
  });
  it("a bare yes does not close a question, a no does", async () => {
    const { s, id } = mk();
    await s.send(id, "go");
    s.handleEvent(ev(id, { type: "permission_request", id: "q1", tool: "AskUserQuestion", summary: "{}" }));
    s.flush();
    expect(await s.answerPending(id, "q1", true)).toBe(false);
    expect(s.get(id)!.chat.pending?.id).toBe("q1");
    expect(await s.answerPending(id, "q1", false)).toBe(true);
  });
  it("refuses a request that is no longer pending", async () => {
    const { s, id, b } = mk();
    (b as { answerQuestion?: unknown }).answerQuestion = vi.fn(async () => {});
    await s.send(id, "go");
    expect(await s.answerQuestion(id, "gone", { a: "b" })).toBe(false);
  });
});

describe("ChatStore botContext and autoFailover", () => {
  it("injects botContext once per version and re-injects automatically when updated", async () => {
    const { b } = backend();
    const s = new ChatStore(b, () => 1000);
    const id = s.create({
      id: "bot:b1",
      cwd: "/tmp/ws",
      projectPath: null,
      projectName: "",
      botContext: "[Tożsamość bota: Badacz]\nPamięć: lubię zwięzłe raporty",
    });

    await s.send(id, "Cześć");
    expect(vi.mocked(b.send).mock.calls[0][1]).toContain("[Tożsamość bota: Badacz]");
    expect(vi.mocked(b.send).mock.calls[0][1]).toContain("Cześć");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s1", interrupted: false }));
    s.flush();

    // Second turn with unchanged botContext must not repeat the system context.
    await s.send(id, "Kolejne pytanie");
    expect(vi.mocked(b.send).mock.calls[1][1]).toBe("Kolejne pytanie");
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s1", interrupted: false }));
    s.flush();

    // Updating botContext (e.g. new MEMORY.md entry) does not restart the process and injects once on next turn.
    expect(s.configure(id, { botContext: "[Tożsamość bota: Badacz]\nPamięć: dodano nowy fakt" })).toBe(true);
    expect(b.close).not.toHaveBeenCalled();
    await s.send(id, "Sprawdź status");
    expect(vi.mocked(b.send).mock.calls[2][1]).toContain("dodano nowy fakt");
  });

  it("automatically fails over a manual-agent bot with autoFailover on usage limit error", async () => {
    const { b } = backend();
    const resolveAuto = vi.fn(async (_prompt: string, opts: { excluded?: string[] }) => {
      expect(opts.excluded).toContain("account:claude-default");
      return {
        agent: "claude",
        accountId: "claude-firma2",
        model: "sonnet",
        effort: "medium",
        reason: "Failover na drugie konto",
        skipped: ["account:claude-default"],
      };
    });
    b.resolveAuto = resolveAuto;

    const s = new ChatStore(b, () => 1000);
    const id = s.create({
      id: "bot:b2",
      cwd: "/tmp/ws",
      projectPath: null,
      projectName: "",
      modelIdx: 0,
      autoModel: false,
      autoFailover: true,
    });

    await s.send(id, "Zrób raport");
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "error", message: "You've hit your weekly limit · resets 10pm" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "s1", interrupted: false }));
    s.flush();

    await vi.waitFor(() => expect(resolveAuto).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2));
    expect(s.get(id)!.meta.account).toBe("claude-firma2");
    expect(b.send).toHaveBeenCalledTimes(2);
  });

  it("passes the bot call to server routing when its Claude account hits a limit", async () => {
    const { b } = backend();
    const refusal = "OpenAI consent is required";
    b.resolveAuto = vi.fn(async (_prompt, options) => {
      expect(options.botCallChat).toBe("bot:b2");
      throw new Error(refusal);
    });
    const store = new ChatStore(b, () => 1000);
    const id = store.create({
      id: "bot:b2", cwd: "/tmp/ws", projectPath: null, projectName: "",
      modelIdx: 0, autoModel: false, autoFailover: true,
    });

    await store.send(id, "Zrób raport", [], false, undefined, true);
    expect(b.send).toHaveBeenCalledWith(id, expect.stringContaining("Zrób raport"), [], true);
    store.handleEvent(ev(id, { type: "turn_start" }));
    store.handleEvent(ev(id, { type: "error", message: "You've hit your weekly limit · resets 10pm" }));
    store.handleEvent(ev(id, { type: "turn_end", sessionId: "s1", interrupted: false }));
    store.flush();

    await vi.waitFor(() => expect(store.get(id)?.chat.error).toContain(refusal));
    expect(b.send).toHaveBeenCalledTimes(1);
    expect(b.resolveAuto).toHaveBeenCalledOnce();
  });

  it("refuses foreign Claude accounts on an Antigravity thread without dropping its session", async () => {
    const { b } = backend();
    const s = new ChatStore(b);
    const id = s.create({
      cwd: "/p",
      projectPath: "/p",
      projectName: "p",
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" },
    });

    await s.send(id, "cześć");
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "agy-sess-1", interrupted: false }));
    s.flush();

    expect(s.configure(id, { account: "firma2" })).toBe(false);
    expect(s.configure(id, { account: "claude-default" })).toBe(false);
    expect(s.get(id)!.meta.account).toBeUndefined();
    expect(s.get(id)!.meta.started).toBe(true);
    expect(s.get(id)!.chat.sessionId).toBe("agy-sess-1");
    expect(b.close).not.toHaveBeenCalled();
  });

  it("heals persisted Antigravity threads with a stale foreign account on seed and clears account when switching via modelIdx or while busy", async () => {
    const { b } = backend();
    const s = new ChatStore(b);
    const base = s.create({
      cwd: "/p",
      projectPath: "/p",
      projectName: "p",
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" },
    });
    const brokenMeta = { ...s.get(base)!.meta, id: "kept-agy", account: "firma2", started: false };
    s.seed(brokenMeta, { ...s.get(base)!.chat, sessionId: "agy-sess-2" });
    expect(s.get("kept-agy")!.meta.account).toBeUndefined();
    await s.send("kept-agy", "wznów");
    expect(b.start).toHaveBeenLastCalledWith(
      "kept-agy", "gemini", "/p", "gemini-4-neon", "high", "ask", "agy-sess-2",
      { disabledMcp: undefined, account: undefined, provider: "agy" },
    );

    // Switching from Claude (with account) to Gemini via modelIdx clears account.
    const claudeId = s.create({ cwd: "/p", projectPath: "/p", projectName: "p", modelIdx: 0, account: "firma2" });
    expect(s.configure(claudeId, { modelIdx: 5 })).toBe(true);
    expect(s.get(claudeId)!.meta.account).toBeUndefined();

    // Switching from Claude (with account) to Antigravity while busy clears account immediately.
    const busyId = s.create({ cwd: "/p", projectPath: "/p", projectName: "p", modelIdx: 0, account: "firma2" });
    await s.send(busyId, "pracuj");
    s.handleEvent(ev(busyId, { type: "turn_start" }));
    s.flush();
    await s.configure(busyId, {
      selectedModel: { agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" },
    });
    expect(s.get(busyId)!.meta.account).toBeUndefined();
    s.handleEvent(ev(busyId, { type: "turn_end", sessionId: "c-sess", interrupted: false }));
    s.flush();
    expect(s.get(busyId)!.meta.account).toBeUndefined();
  });
});

describe("another account for a conversation", () => {
  // What Claude knows of a conversation lies in the folder of the account it worked on.
  const talked = async (carried: boolean, account?: string) => {
    const all = mk();
    all.b.carry = vi.fn(async () => carried);
    if (account) await all.s.configure(all.id, { account });
    await all.s.send(all.id, "pierwsze pytanie");
    for (const e of [{ type: "turn_start" }, { type: "text_delta", text: "pierwsza odpowiedź" }, { type: "turn_end", sessionId: "sess-1", interrupted: false }]) all.s.handleEvent(ev(all.id, e));
    all.s.flush();
    return all;
  };
  const lastStart = (calls: string[]) => calls.filter((c) => c.startsWith("start")).at(-1)!;
  const lastSend = (calls: string[]) => calls.filter((c) => c.startsWith("send")).at(-1)!;
  const said = (s: ChatStore, id: string) => JSON.stringify(s.get(id)!.chat.turns);

  it("takes the agent's own record to the new account and goes on with it", async () => {
    const { s, id, b, calls } = await talked(true);
    expect(await s.configure(id, { account: "claude-work" })).toBe(true);
    await s.send(id, "drugie");
    expect(b.carry).toHaveBeenCalledExactlyOnceWith("/p", undefined, "claude-work", "sess-1");
    expect(lastStart(calls)).toMatch(/ resume sess-1$/);
    expect(lastSend(calls)).toBe("send c1 drugie");
    expect(said(s, id)).not.toContain("nie mógł wznowić");
  });

  it("gives the new agent the words and says so when the record cannot be taken", async () => {
    const { s, id, calls } = await talked(false);
    await s.configure(id, { account: "claude-work" });
    await s.send(id, "drugie");
    expect(lastStart(calls)).not.toContain("resume");
    expect(lastSend(calls)).toContain("pierwsze pytanie");
    expect(lastSend(calls)).toContain("pierwsza odpowiedź");
    expect(said(s, id)).toContain("nie mógł wznowić");
  });

  it("takes the record from the account that has it, after changes without a message between", async () => {
    const { s, id, b } = await talked(true);
    await s.configure(id, { account: "claude-work" });
    await s.configure(id, { account: "claude-third" });
    await s.send(id, "drugie");
    expect(b.carry).toHaveBeenCalledExactlyOnceWith("/p", undefined, "claude-third", "sess-1");
  });

  it("copies nothing when the account is changed back before the next message", async () => {
    const { s, id, b, calls } = await talked(true, "claude-home");
    await s.configure(id, { account: "claude-work" });
    await s.configure(id, { account: "claude-home" });
    await s.send(id, "drugie");
    expect(b.carry).not.toHaveBeenCalled();
    expect(lastStart(calls)).toMatch(/ resume sess-1$/);
  });

  it("lets the answer finish and changes the account after it", async () => {
    const { s, id, b, calls } = await talked(true);
    await s.send(id, "drugie");
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.flush();
    await s.configure(id, { account: "claude-work" });
    expect(s.waits(id)).toBe(true);
    expect(calls).not.toContain("close c1");
    for (const e of [{ type: "text_delta", text: "cała druga odpowiedź" }, { type: "turn_end", sessionId: "sess-1", interrupted: false }]) s.handleEvent(ev(id, e));
    s.flush();
    await s.send(id, "trzecie");
    expect(said(s, id)).toContain("cała druga odpowiedź");
    expect(b.carry).toHaveBeenCalledExactlyOnceWith("/p", undefined, "claude-work", "sess-1");
    expect(lastStart(calls)).toMatch(/ resume sess-1$/);
  });

  it("re-injects rejected ideas on start, after compaction, and when a permission is denied", async () => {
    clearRejectedIdeasCache();
    const { s, id, b } = mk();
    const m = addRejectedIdea("/p", "mockup", "Ekran", "Bez karuzeli", id)!;
    await s.send(id, "pierwsze");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("[Odrzucone pomysły");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("[Makieta: Ekran] Bez karuzeli");

    // Second turn without changes does not spam the same list again.
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    await s.send(id, "drugie");
    expect(vi.mocked(b.send).mock.lastCall![1]).toBe("drugie");

    // After conversation compaction completes, Desk re-injects the rejected list automatically.
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "compaction", state: "done", before: 40_000, after: 10_000 }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    await s.send(id, "po skróceniu");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("[Odrzucone pomysły");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("Bez karuzeli");

    // Denying a permission automatically adds it to rejected ideas and injects it next turn.
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "permission_request", id: "req-1", tool: "Bash", summary: "npm run migrate" }));
    s.flush();
    await s.answer(id, "req-1", false);
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    expect(getRejectedIdeas("/p", id).some((x) => x.text.includes("npm run migrate"))).toBe(true);
    await s.send(id, "kolejne");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("[Zadanie: Bash] npm run migrate");

    // Deleting the mockup entry stops injecting it after another compaction.
    removeRejectedIdea(m.id);
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "compaction", state: "done" }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    await s.send(id, "po usunięciu");
    expect(vi.mocked(b.send).mock.lastCall![1]).not.toContain("Bez karuzeli");
    expect(vi.mocked(b.send).mock.lastCall![1]).toContain("npm run migrate");
    clearRejectedIdeasCache();
  });
});

describe("owner shell commands in ChatStore", () => {
  it("works before the agent starts without waking it, attaches output once to the next message, and keeps streaming turns intact", async () => {
    const { s, id, b } = mk();

    // 1. Before agent starts (`started: false`): shell events land without starting the agent or marking busy.
    s.handleEvent(ev(id, { type: "shell_start", id: "sh-1", command: "git status -s", cwd: "/p" }));
    s.handleEvent(ev(id, { type: "shell_output", id: "sh-1", output: " M a.ts\n" }));
    s.handleEvent(ev(id, { type: "shell_end", id: "sh-1", ok: true, exitCode: 0, stopped: false, output: " M a.ts\n", ms: 40 }));
    s.flush();
    expect(b.start).not.toHaveBeenCalled();
    expect(b.send).not.toHaveBeenCalled();
    expect(s.get(id)!.chat.busy).toBe(false);
    expect(s.get(id)!.chat.turns).toMatchObject([{ role: "shell", id: "sh-1", command: "git status -s", status: "ok", exitCode: 0, delivered: false }]);

    // 2. Next owner message carries the owner-run command block once and marks it delivered.
    await s.send(id, "Co o tym myślisz?");
    const sentFirst = vi.mocked(b.send).mock.lastCall![1];
    expect(sentFirst).toContain("Polecenie uruchomił właściciel");
    expect(sentFirst).toContain("git status -s");
    expect(sentFirst).toContain("M a.ts");
    expect(sentFirst).toContain("Kod wyjścia / Exit code: 0");
    expect(s.get(id)!.chat.turns[0]).toMatchObject({ role: "shell", id: "sh-1", delivered: true });

    // 3. Running a shell command WHILE the agent turn is streaming does not hijack the agent turn.
    s.handleEvent(ev(id, { type: "turn_start" }));
    s.handleEvent(ev(id, { type: "text_delta", text: "Sprawdzam " }));
    s.handleEvent(ev(id, { type: "shell_start", id: "sh-2", command: "pwd", cwd: "/p" }));
    s.handleEvent(ev(id, { type: "text_delta", text: "dalej." }));
    s.handleEvent(ev(id, { type: "shell_end", id: "sh-2", ok: true, exitCode: 0, stopped: false, output: "/p\n", ms: 10 }));
    s.handleEvent(ev(id, { type: "turn_end", sessionId: "sess-1", interrupted: false }));
    s.flush();
    const agentTurns = s.get(id)!.chat.turns.filter((t) => t.role === "agent");
    expect(agentTurns).toHaveLength(1);
    expect(agentTurns[0].blocks).toEqual([{ kind: "text", text: "Sprawdzam dalej." }]);

    // 4. Subsequent message includes only sh-2 (not already-delivered sh-1).
    await s.send(id, "I jeszcze to");
    const sentSecond = vi.mocked(b.send).mock.lastCall![1];
    expect(sentSecond).not.toContain("git status -s");
    expect(sentSecond).toContain("pwd");
  });

  it("closes backend shells when a thread with a running shell closes even if no agent started", async () => {
    const { s, id, b } = mk();
    s.handleEvent(ev(id, { type: "shell_start", id: "sh-run", command: "sleep 60", cwd: "/p" }));
    s.flush();
    expect(s.get(id)!.meta.started).toBe(false);
    await s.close(id);
    expect(b.close).toHaveBeenCalledWith(id);
  });
});
