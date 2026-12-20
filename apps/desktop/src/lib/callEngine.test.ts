import { describe, expect, it } from "vitest";
import { CallEngine } from "./callEngine";
import { MicLease } from "./micLease";

function make(opts: { mic?: MicLease; interruptClears?: boolean; claim?: boolean | (() => Promise<boolean>) } = {}) {
  const dismissed: string[] = [];
  const spoken: string[] = [];
  const calls: string[] = [];
  const sent: string[] = [];
  let busy = false;
  const created: string[] = [];
  const engine = new CallEngine(
    {
      create: () => (created.push("chat-1"), "chat-1"),
      send: async (_id, text) => {
        // The real store drops a send while a turn is still running.
        if (busy) return;
        busy = true;
        sent.push(text);
      },
      interrupt: async () => {
        calls.push("interrupt");
        if (opts.interruptClears) setTimeout(() => (busy = false), 40);
      },
      flush: () => {},
      isBusy: () => busy,
    },
    {
      homeDir: async () => "/Users/x",
      voiceStart: async () => void calls.push("voiceStart"),
      voiceStop: async () => void calls.push("voiceStop"),
      voiceSpeak: async (t) => void spoken.push(t),
      voiceSpeakStop: async () => void calls.push("speakStop"),
      voiceCallStart: async () => {},
      callPendingDismiss: async (id) => {
        dismissed.push(id);
        return typeof opts.claim === "function" ? opts.claim() : (opts.claim ?? true);
      },
    },
    Date.now,
    opts.mic ?? new MicLease(),
  );
  return { engine, dismissed, spoken, calls, sent, created, setBusy: (b: boolean) => (busy = b) };
}

const delta = (text: string) => ({ chatId: "chat-1", type: "text_delta", text }) as any;
const incoming = (extra: object = {}) => ({ id: "c1", agent: "claude", title: "t", reason: "", ...extra }) as any;
const loud = (engine: CallEngine) => {
  for (let i = 0; i < 3; i++) engine.handleVoiceLevel({ level: 0.9, rms: 0.1, muted: false } as any);
};

describe("CallEngine stops the phone ringing", () => {
  it("dismisses the ring on answer, decline and an ignored second ring", async () => {
    const a = make();
    a.engine.handleIncoming(incoming({ id: "r1" }));
    a.engine.handleIncoming(incoming({ id: "r2" })); // ignored: r1 is ringing
    await a.engine.answer();
    expect(a.dismissed).toEqual(["r2", "r1"]);
    const d = make();
    d.engine.handleIncoming(incoming({ id: "r3" }));
    d.engine.decline();
    expect(d.dismissed).toEqual(["r3"]);
  });
});

describe("CallEngine after hang-up", () => {
  it("interrupts the turn on end() and ignores the agent's later text", async () => {
    const { engine, spoken, calls } = make();
    engine.handleIncoming(incoming({ initialPrompt: "Zrób to." }));
    await engine.answer();
    engine.end();
    expect(calls).toContain("interrupt");
    engine.handleChatEvent(delta("Zaczynam pracę nad tym. "));
    engine.handleChatEvent(delta("Kolejne zdanie. "));
    expect(engine.getSnapshot().phase).toBe("ended");
    expect(spoken).toEqual([]);
  });

  it("interrupts and stays silent after decline()", async () => {
    const { engine, spoken } = make();
    engine.handleIncoming(incoming());
    engine.decline();
    engine.handleChatEvent(delta("Cześć. "));
    expect(spoken).toEqual([]);
  });
});

describe("CallEngine barge-in", () => {
  it("interrupts the turn and drops the rest of the reply until the next message", async () => {
    const { engine, spoken, calls } = make();
    engine.handleIncoming(incoming({ initialPrompt: "Zrób to." }));
    await engine.answer();
    engine.handleChatEvent(delta("Pierwsze zdanie. "));
    engine.handleVoiceSpeaking({ state: "start", text: "Pierwsze zdanie." } as any);
    loud(engine);
    expect(calls).toContain("speakStop");
    expect(calls).toContain("interrupt");
    engine.handleChatEvent(delta("Drugie zdanie po przerwaniu. "));
    expect(spoken).not.toContain("Drugie zdanie po przerwaniu.");
  });

  it("speaks again after the next user message", async () => {
    const { engine, spoken, setBusy } = make();
    engine.handleIncoming(incoming());
    await engine.answer();
    engine.handleVoiceSpeaking({ state: "start", text: "x" } as any);
    loud(engine);
    engine.handleChatEvent(delta("Stare. "));
    await engine.sendUserMessage("Dalej");
    setBusy(false);
    engine.handleChatEvent(delta("Nowa odpowiedź. "));
    expect(spoken).toEqual(["Nowa odpowiedź."]);
  });
});

describe("CallEngine message after an interrupt", () => {
  it("waits for the interrupted turn to close instead of dropping the words", async () => {
    const { engine, sent, calls } = make({ interruptClears: true });
    engine.handleIncoming(incoming({ initialPrompt: "Pierwsze." }));
    await engine.answer();
    expect(sent).toEqual(["Pierwsze."]);
    await engine.sendUserMessage("Zmień to na drugie");
    expect(calls).toContain("interrupt");
    expect(sent).toEqual(["Pierwsze.", "Zmień to na drugie"]);
  });
});

describe("CallEngine mic ownership", () => {
  it("hanging up does not stop a mic that a live session took over", async () => {
    const mic = new MicLease();
    const { engine, calls } = make({ mic });
    engine.handleIncoming(incoming());
    await engine.answer();
    mic.acquire("live");
    engine.end();
    expect(calls).not.toContain("voiceStop");
    expect(mic.owner).toBe("live");
  });

  it("hanging up stops the mic the call owns", async () => {
    const mic = new MicLease();
    const { engine, calls } = make({ mic });
    engine.handleIncoming(incoming());
    await engine.answer();
    engine.end();
    expect(calls).toContain("voiceStop");
    expect(mic.owner).toBeNull();
  });

  it("ignores voice finals once a live session takes the mic lease (D02)", async () => {
    const mic = new MicLease();
    const { engine, sent } = make({ mic });
    await engine.startLive(incoming({ initialPrompt: null }));
    mic.acquire("live");
    engine.handleVoiceFinal({ text: "only meant for screen", language: null, durationMs: 500 });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).not.toContain("only meant for screen");
  });

  it("routes transcripts by bound capture id and ignores hold-tagged or foreign finals", async () => {
    const mic = new MicLease();
    const { engine, sent } = make({ mic });
    await engine.startLive(incoming({ initialPrompt: null }));
    engine.handleVoiceState({ listening: true, held: false, captureId: 5, owner: "call" });
    engine.handleVoiceFinal({ text: "stale capture", language: null, durationMs: 300, captureId: 4, owner: "call" });
    engine.handleVoiceFinal({ text: "hold question", language: null, durationMs: 300, holdId: 1, owner: "hold" });
    engine.handleVoiceFinal({ text: "for live", language: null, durationMs: 300, captureId: 5, owner: "live" });
    engine.handleVoiceFinal({ text: "for call", language: null, durationMs: 300, captureId: 5, owner: "call" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual(["for call"]);
  });
});

describe("CallEngine answer needs the one atomic claim", () => {
  it("D01 a ring the phone already took opens no chat, no microphone and sends no prompt", async () => {
    const lost = make({ claim: false });
    lost.engine.handleIncoming(incoming({ id: "r1", initialPrompt: "Zrób to.", reason: "Cześć." }));
    await lost.engine.answer();
    expect(lost.created).toEqual([]);
    expect(lost.sent).toEqual([]);
    expect(lost.spoken).toEqual([]);
    expect(lost.calls).not.toContain("voiceStart");
    expect(lost.engine.getSnapshot().phase).toBe("declined");
  });

  it("a won claim answers once, with the first prompt", async () => {
    const won = make({ claim: true });
    won.engine.handleIncoming(incoming({ id: "r1", initialPrompt: "Zrób to." }));
    await won.engine.answer();
    expect(won.created).toEqual(["chat-1"]);
    expect(won.sent).toEqual(["Zrób to."]);
    expect(won.dismissed).toEqual(["r1"]);
  });

  it("hanging up while the claim is pending does not start the call", async () => {
    let release!: (v: boolean) => void;
    const gate = new Promise<boolean>((r) => (release = r));
    const slow = make({ claim: () => gate });
    slow.engine.handleIncoming(incoming({ id: "r1" }));
    const answering = slow.engine.answer();
    await new Promise((r) => setTimeout(r, 0)); // the claim is now in flight
    slow.engine.decline();
    release(true);
    await answering;
    expect(slow.created).toEqual([]);
  });
});
