import { describe, expect, it, vi } from "vitest";
import type { ChatEvent, IncomingCallEvent } from "@desk2/protocol";
import {
  callReducer,
  cleanForSpeech,
  describeCallFolder,
  emptySentenceBuffer,
  evaluateBargeIn,
  extractReplySignal,
  flushSentenceBuffer,
  formatCallDuration,
  initialCallState,
  isValidCallCwd,
  pushSentenceChunk,
  splitSentences,
} from "./callModel";
import { CallEngine, type CallBackend, type CallChatHandle } from "./callEngine";
import { DEFAULT_CHAT } from "./chatCatalog";
import { ChatStore, type ChatBackend } from "./chatStore";

const SAMPLE_CALL: IncomingCallEvent = {
  id: "call-1",
  agent: "claude",
  title: "Claude dzwoni",
  subtitle: "acme-crm · lider",
  reason: "Testy przeszły. Czy uruchomić migrację?",
};

describe("callModel: sentence splitting", () => {
  it("splits complete sentences across streaming chunks and preserves decimals/abbreviations", () => {
    let buf = emptySentenceBuffer();
    const out: string[] = [];

    for (const chunk of ["Cześć Adam. ", "Wersja 2.0 jest np. got", "owa! Czy dr. Kowalski może? ", "Tak"]) {
      const res = pushSentenceChunk(buf, chunk);
      out.push(...res.sentences);
      buf = res.rest;
    }

    expect(out).toEqual([
      "Cześć Adam.",
      "Wersja 2.0 jest np. gotowa!",
      "Czy dr. Kowalski może?",
    ]);
    expect(buf.pending).toBe("Tak");

    const flushed = flushSentenceBuffer(buf);
    expect(flushed.sentence).toBe("Tak");
    expect(flushed.rest.pending).toBe("");
  });

  it("handles ellipsis, paragraph breaks, and markdown cleanup", () => {
    expect(splitSentences("Sprawdzam... Gotowe.\n\n**Wynik:** `ok` [PR](https://example.com)")).toEqual([
      "Sprawdzam...",
      "Gotowe.",
      "Wynik: ok PR",
    ]);
    expect(cleanForSpeech("Zobacz:\n```ts\nconst x = 1;\n```\nKoniec.")).toBe("Zobacz: (fragment kodu) Koniec.");
  });

  it("waits on trailing punctuation without whitespace until more text or flush", () => {
    const res = pushSentenceChunk(emptySentenceBuffer(), "Wszystko działa.");
    expect(res.sentences).toEqual([]);
    expect(res.rest.pending).toBe("Wszystko działa.");
    expect(flushSentenceBuffer(res.rest).sentence).toBe("Wszystko działa.");
  });
});

describe("callModel: barge-in detection", () => {
  it("triggers only after consecutive loud frames while active, speaking, unmuted, and enabled", () => {
    let hot = 0;
    let r = evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: true, muted: false, level: 0.4, hotFrames: hot });
    expect(r).toEqual({ trigger: false, hotFrames: 1 });
    hot = r.hotFrames;

    r = evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: true, muted: false, level: 0.5, hotFrames: hot });
    expect(r).toEqual({ trigger: false, hotFrames: 2 });
    hot = r.hotFrames;

    r = evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: true, muted: false, level: 0.6, hotFrames: hot });
    expect(r).toEqual({ trigger: true, hotFrames: 0 });
  });

  it("resets hot frames on quiet input or when suppressed", () => {
    expect(evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: true, muted: false, level: 0.1, hotFrames: 2 }))
      .toEqual({ trigger: false, hotFrames: 0 });
    expect(evaluateBargeIn({ phase: "active", bargeInEnabled: false, speaking: true, muted: false, level: 0.9, hotFrames: 2 }))
      .toEqual({ trigger: false, hotFrames: 0 });
    expect(evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: false, muted: false, level: 0.9, hotFrames: 2 }))
      .toEqual({ trigger: false, hotFrames: 0 });
    expect(evaluateBargeIn({ phase: "active", bargeInEnabled: true, speaking: true, muted: true, level: 0.9, hotFrames: 2 }))
      .toEqual({ trigger: false, hotFrames: 0 });
    expect(evaluateBargeIn({ phase: "ringing", bargeInEnabled: true, speaking: true, muted: false, level: 0.9, hotFrames: 2 }))
      .toEqual({ trigger: false, hotFrames: 0 });
  });
});

describe("callModel: state machine", () => {
  it("transitions idle -> ringing -> active -> ended and ignores invalid hijack", () => {
    let s = initialCallState();
    s = callReducer(s, { type: "incoming", call: SAMPLE_CALL, at: 100 });
    expect(s.phase).toBe("ringing");

    // Second incoming call must not replace the ringing one.
    const other: IncomingCallEvent = { ...SAMPLE_CALL, id: "call-2", title: "Inny" };
    expect(callReducer(s, { type: "incoming", call: other, at: 150 })).toBe(s);

    s = callReducer(s, { type: "answer", chatId: "chat-1", at: 1000 });
    expect(s.phase).toBe("active");
    expect(s.chatId).toBe("chat-1");
    expect(s.listening).toBe(true);

    s = callReducer(s, { type: "tick", at: 66_000 });
    expect(s.elapsedSec).toBe(65);
    expect(formatCallDuration(s.elapsedSec)).toBe("1:05");

    s = callReducer(s, { type: "end", at: 70_000 });
    expect(s.phase).toBe("ended");
    expect(s.listening).toBe(false);
    expect(s.speaking).toBe(false);
  });

  it("transitions ringing -> declined and prevents answering after decline", () => {
    let s = callReducer(initialCallState(), { type: "incoming", call: SAMPLE_CALL, at: 0 });
    s = callReducer(s, { type: "decline", at: 500 });
    expect(s.phase).toBe("declined");
    expect(callReducer(s, { type: "answer", chatId: "c", at: 600 })).toBe(s);
  });

  it("extracts reply signals only for the active chat id", () => {
    const delta: ChatEvent = { chatId: "chat-1", type: "text_delta", text: "Hej" };
    expect(extractReplySignal(delta, "chat-1")).toEqual({ kind: "delta", text: "Hej" });
    expect(extractReplySignal(delta, "chat-other")).toEqual({ kind: "none" });
    expect(extractReplySignal({ chatId: "chat-1", type: "turn_end", sessionId: null, interrupted: false }, "chat-1"))
      .toEqual({ kind: "end" });
  });
});

describe("callModel: folder description", () => {
  it("resolves project name/path for valid cwd and marks missing or invalid cwd as read-only home fallback", () => {
    expect(isValidCallCwd("/Users/adam/projects/acme-crm")).toBe(true);
    expect(isValidCallCwd("C:\\work\\app")).toBe(true);
    expect(isValidCallCwd("")).toBe(false);
    expect(isValidCallCwd("   ")).toBe(false);
    expect(isValidCallCwd("relative/path")).toBe(false);
    expect(isValidCallCwd("/Users/adam/bad\npath")).toBe(false);

    expect(
      describeCallFolder(
        { ...SAMPLE_CALL, cwd: "/Users/adam/projects/acme-crm" },
        "/Users/adam",
        [{ path: "/Users/adam/projects/acme-crm", name: "Acme CRM" }],
      ),
    ).toEqual({ name: "Acme CRM", path: "/Users/adam/projects/acme-crm", readOnly: false });

    expect(
      describeCallFolder({ ...SAMPLE_CALL, cwd: "/Users/adam/projects/other" }, "/Users/adam", []),
    ).toEqual({ name: "other", path: "/Users/adam/projects/other", readOnly: false });

    expect(describeCallFolder(SAMPLE_CALL, "/Users/adam", [])).toEqual({
      name: "",
      path: "",
      readOnly: true,
    });
  });
});

describe("CallEngine integration (mocked backends, silent)", () => {
  function setup() {
    const chat: CallChatHandle = {
      create: vi.fn(() => "chat-live"),
      send: vi.fn(async () => {}),
      interrupt: vi.fn(async () => {}),
      flush: vi.fn(),
      isBusy: vi.fn(() => false),
    };
    const backend: CallBackend = {
      homeDir: vi.fn(async () => "/Users/adam"),
      voiceStart: vi.fn(async () => {}),
      voiceStop: vi.fn(async () => {}),
      voiceSpeak: vi.fn(async () => {}),
      voiceSpeakStop: vi.fn(async () => {}),
      voiceCallStart: vi.fn(async () => {}),
      onError: vi.fn(),
    };
    const engine = new CallEngine(chat, backend, () => 1000);
    return { engine, chat, backend };
  }

  it("answers incoming call, speaks reason sentence-by-sentence, forwards user speech, speaks reply, and barges in", async () => {
    const { engine, chat, backend } = setup();
    engine.handleIncoming(SAMPLE_CALL);
    await engine.answer();

    expect(engine.getSnapshot().phase).toBe("active");
    expect(chat.create).toHaveBeenCalledTimes(1);
    expect(chat.create).toHaveBeenCalledWith({
      cwd: "/Users/adam",
      projectPath: null,
      projectName: "",
      perm: "read",
      title: "Claude dzwoni",
    });
    expect(backend.voiceStart).toHaveBeenCalledWith({ language: "pl-PL", owner: "call" });
    // Reverb splits the text itself, and gets the next sentence ready while it says the one before.
    expect(backend.voiceSpeak).toHaveBeenCalledExactlyOnceWith("Testy przeszły. Czy uruchomić migrację?", "reverb");

    engine.handleVoiceFinal({ text: "Tak, sprawdź staging.", language: "pl-PL", durationMs: 900 });
    await Promise.resolve();
    expect(chat.send).toHaveBeenCalledWith("chat-live", "Tak, sprawdź staging.");

    engine.handleChatEvent({ chatId: "chat-live", type: "text_delta", text: "Jasne. " });
    engine.handleChatEvent({ chatId: "chat-live", type: "text_delta", text: "Uruchamiam" });
    engine.handleChatEvent({ chatId: "chat-live", type: "turn_end", sessionId: "s1", interrupted: false });
    expect(backend.voiceSpeak).toHaveBeenCalledWith("Jasne.", "reverb");
    expect(backend.voiceSpeak).toHaveBeenCalledWith("Uruchamiam", "reverb");

    // Barge-in during TTS stops speaking and keeps listening.
    engine.handleVoiceSpeaking({ state: "start", text: "Jasne." });
    vi.mocked(backend.voiceSpeakStop).mockClear();
    engine.handleVoiceLevel({ level: 0.7, rms: 0.056, muted: false });
    engine.handleVoiceLevel({ level: 0.7, rms: 0.056, muted: false });
    expect(backend.voiceSpeakStop).not.toHaveBeenCalled();
    engine.handleVoiceLevel({ level: 0.7, rms: 0.056, muted: false });
    expect(backend.voiceSpeakStop).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().speaking).toBe(false);
    expect(engine.getSnapshot().listening).toBe(true);

    engine.end();
    expect(backend.voiceStop).toHaveBeenCalledWith({ owner: "call" });
    expect(engine.getSnapshot().phase).toBe("ended");
  });

  it("uses ask permission mode with a valid project cwd and sends initialPrompt only after answer as first transcript line", async () => {
    const { engine, chat, backend } = setup();
    const call: IncomingCallEvent = {
      ...SAMPLE_CALL,
      cwd: "/Users/adam/projects/acme-crm",
      initialPrompt: "Sprawdź migrację\ni testy",
    };

    engine.handleIncoming(call);
    expect(chat.create).not.toHaveBeenCalled();
    expect(chat.send).not.toHaveBeenCalled();
    expect(engine.getSnapshot().lines).toEqual([]);

    await engine.answer();
    expect(backend.homeDir).not.toHaveBeenCalled();
    expect(chat.create).toHaveBeenCalledWith({
      cwd: "/Users/adam/projects/acme-crm",
      projectPath: "/Users/adam/projects/acme-crm",
      projectName: "acme-crm",
      perm: "ask",
      title: "Claude dzwoni",
    });
    expect(engine.getSnapshot().lines[0]).toEqual({
      role: "u",
      text: "Sprawdź migrację\ni testy",
      at: 1000,
    });
    expect(chat.send).toHaveBeenCalledTimes(1);
    expect(chat.send).toHaveBeenCalledWith("chat-live", "Sprawdź migrację\ni testy");
  });

  it("falls back to home folder in read mode (never /tmp) when cwd is missing or invalid", async () => {
    for (const cwd of [undefined, null, "", "   ", "relative/dir", "/Users/adam/bad\x00dir"]) {
      const { engine, chat, backend } = setup();
      engine.handleIncoming({ ...SAMPLE_CALL, cwd });
      await engine.answer();

      expect(backend.homeDir).toHaveBeenCalledTimes(1);
      expect(chat.create).toHaveBeenCalledWith({
        cwd: "/Users/adam",
        projectPath: null,
        projectName: "",
        perm: "read",
        title: "Claude dzwoni",
      });
    }
  });

  it("refuses to answer without falling back to /tmp when homeDir fails or returns empty", async () => {
    for (const impl of [async () => { throw new Error("no home"); }, async () => ""]) {
      const { engine, chat, backend } = setup();
      vi.mocked(backend.homeDir).mockImplementation(impl);
      engine.handleIncoming(SAMPLE_CALL);
      await engine.answer();

      expect(engine.getSnapshot().phase).toBe("ringing");
      expect(chat.create).not.toHaveBeenCalled();
      expect(backend.onError).toHaveBeenCalledTimes(1);
    }
  });

  it("startLive uses ask mode for projects, read mode in home folder without cwd, and records initialPrompt first", async () => {
    const withProject = setup();
    await withProject.engine.startLive({
      ...SAMPLE_CALL,
      cwd: "/Users/adam/projects/desk",
      initialPrompt: "Zacznij od przeglądu",
    });
    expect(withProject.chat.create).toHaveBeenCalledWith({
      cwd: "/Users/adam/projects/desk",
      projectPath: "/Users/adam/projects/desk",
      projectName: "desk",
      perm: "ask",
      title: "Claude dzwoni",
    });
    expect(withProject.engine.getSnapshot().lines[0]).toEqual({
      role: "u",
      text: "Zacznij od przeglądu",
      at: 1000,
    });
    expect(withProject.chat.send).toHaveBeenCalledWith("chat-live", "Zacznij od przeglądu");

    const withoutProject = setup();
    await withoutProject.engine.startLive({ ...SAMPLE_CALL, cwd: null, reason: "" });
    expect(withoutProject.chat.create).toHaveBeenCalledWith({
      cwd: "/Users/adam",
      projectPath: null,
      projectName: "",
      perm: "read",
      title: "Claude dzwoni",
    });
  });

  it("overrides ChatStore default YOLO mode with ask or read when starting a call chat", async () => {
    expect(DEFAULT_CHAT.perm).toBe("yolo");

    const chatBackend: ChatBackend = {
      start: vi.fn(async () => {}),
      send: vi.fn(async () => {}),
      interrupt: vi.fn(async () => {}),
      answer: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const store = new ChatStore(chatBackend, () => 1000);
    const backend: CallBackend = {
      homeDir: vi.fn(async () => "/Users/adam"),
      voiceStart: vi.fn(async () => {}),
      voiceStop: vi.fn(async () => {}),
      voiceSpeak: vi.fn(async () => {}),
      voiceSpeakStop: vi.fn(async () => {}),
      voiceCallStart: vi.fn(async () => {}),
    };
    const engine = new CallEngine(
      {
        create: (opts) => store.create(opts),
        send: (chatId, text) => store.send(chatId, text),
        interrupt: (chatId) => store.interrupt(chatId),
        flush: () => store.flush(),
        isBusy: (chatId) => Boolean(store.get(chatId)?.chat.busy),
      },
      backend,
      () => 1000,
    );

    engine.handleIncoming({
      ...SAMPLE_CALL,
      cwd: "/Users/adam/projects/acme-crm",
      initialPrompt: "Sprawdź status",
    });
    await engine.answer();
    await Promise.resolve();
    await Promise.resolve();

    expect(chatBackend.start).toHaveBeenLastCalledWith(
      expect.any(String),
      "claude",
      "/Users/adam/projects/acme-crm",
      "opus",
      "high",
      "ask",
      null,
    );

    engine.end();
    engine.handleIncoming({
      ...SAMPLE_CALL,
      id: "call-2",
      cwd: null,
      initialPrompt: "Podsumuj",
    });
    await engine.answer();
    await Promise.resolve();
    await Promise.resolve();

    expect(chatBackend.start).toHaveBeenLastCalledWith(
      expect.any(String),
      "claude",
      "", // no project: the backend gives the call a private empty folder, never home
      "opus",
      "high",
      "read",
      null,
    );
  });
});

describe("simulated rings", () => {
  it("every ringing occurrence has its own id", async () => {
    const { newSimulatedCall } = await import("./callModel");
    const ids = new Set([newSimulatedCall().id, newSimulatedCall().id, newSimulatedCall().id]);
    expect(ids.size).toBe(3);
  });
});
