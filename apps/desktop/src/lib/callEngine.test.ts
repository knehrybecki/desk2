// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallEngine, type CallBackend } from "./callEngine";
import { MicLease } from "./micLease";
import { setTtsOutputMode } from "./voiceDefaults";

function make(opts: { mic?: MicLease; interruptClears?: boolean; backend?: Partial<CallBackend>; claim?: boolean | (() => Promise<boolean>) } = {}) {
  const dismissed: string[] = [];
  const spoken: string[] = [];
  const calls: string[] = [];
  const sent: string[] = [];
  let busy = false;
  const created: string[] = [];
  const engine = new CallEngine(
    {
      create: () => (created.push("chat-1"), "chat-1"),
      openBot: async (id) => {
        if (id === "gone") throw new Error("Tego bota już nie ma.");
        return `bot:${id}`;
      },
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
      ...opts.backend,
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

describe("what is for Desk itself", () => {
  const backend: Partial<CallBackend> = {
    evening: (text) => (text === "Kończę na dziś" ? Promise.resolve("Cisza do 7:00.") : null),
    agentCallAnswer: async () => "s1",
  };

  it("is answered out loud and never reaches the agent", async () => {
    const a = make({ backend });
    await a.engine.startLive(incoming({ id: "l1", initialPrompt: null }));
    const before = a.sent.length;
    await a.engine.sendUserMessage("Kończę na dziś");
    expect(a.sent).toHaveLength(before);
    expect(a.spoken.at(-1)).toBe("Cisza do 7:00.");
    expect(a.engine.getSnapshot().lines.slice(-2).map((l) => l.text)).toEqual(["Kończę na dziś", "Cisza do 7:00."]);
    await a.engine.sendUserMessage("Co robią moje sesje?");
    expect(a.sent).toHaveLength(before + 1);
  });

  it("stays with the session in a call about that session", async () => {
    const evening = vi.fn(() => null);
    const a = make({ backend: { ...backend, evening } });
    a.engine.handleIncoming(incoming({ sessionSlug: "p" }));
    await a.engine.answer();
    await a.engine.sendUserMessage("Kończę na dziś");
    expect(evening).not.toHaveBeenCalled();
  });
});

describe("the voice of an agent that calls", () => {
  const listen = () => {
    const said: [string, string | undefined][] = [];
    const warmed: string[] = [];
    const a = make({ backend: {
      voiceSpeak: async (text, engine) => void said.push([text, engine]),
      voiceWarm: async () => void warmed.push("reverb"),
      agentCallAnswer: async () => "s1",
    } });
    return { ...a, said, warmed };
  };
  afterEach(() => localStorage.clear());

  it("is Reverb, which gets ready while the phone still rings, and hears the whole text at once", async () => {
    const a = listen();
    a.engine.handleIncoming(incoming({ sessionSlug: "p", reason: "Testy przeszły. Scalić?" }));
    expect(a.warmed).toEqual(["reverb"]);
    a.engine.handleIncoming(incoming({ id: "c2", sessionSlug: "p" })); // busy: nothing to get ready for
    expect(a.warmed).toHaveLength(1);
    await a.engine.answer();
    expect(a.said).toEqual([["Testy przeszły. Scalić?", "reverb"]]);
  });

  it("stays the one chosen in Options", async () => {
    for (const [mode, said] of [["piper", [["Gotowe.", "piper"]]], ["off", []]] as const) {
      setTtsOutputMode(mode);
      const a = listen();
      a.engine.handleIncoming(incoming({ sessionSlug: "p", reason: "Gotowe." }));
      await a.engine.answer();
      expect(a.warmed, mode).toEqual([]);
      expect(a.said, mode).toEqual(said);
    }
  });

  it("does not change a conversation that the person starts", async () => {
    const a = listen();
    a.engine.handleIncoming(incoming());
    a.engine.decline();
    await a.engine.startLive(incoming({ id: "l1" }), undefined, { greeting: "Słucham." });
    expect(a.said).toEqual([["Słucham.", "piper"]]);
    a.engine.end();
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

describe("a bot that calls", () => {
  const greeting = "Siema, tu Naprawy. Dzwonię z wynikiem zaplanowanej pracy.";

  it("introduces itself and goes on in its own conversation", async () => {
    const a = make();
    a.engine.handleIncoming(incoming({ id: "bot-call-1", botId: "b1", reason: "Bot ma wynik.", greeting }));
    await a.engine.answer();
    expect(a.dismissed).toEqual(["bot-call-1"]);
    expect(a.created).toEqual([]);
    expect(a.spoken.join(" ")).toContain(greeting);
    expect(a.engine.getSnapshot()).toMatchObject({ phase: "active", chatId: "bot:b1", lines: [{ role: "a", text: greeting }] });
    await a.engine.sendUserMessage("Popraw to.");
    expect(a.sent).toEqual(["Popraw to."]);
  });

  it("is silent when the phone was first or the bot is gone", async () => {
    const taken = make({ claim: false });
    taken.engine.handleIncoming(incoming({ botId: "b1", greeting }));
    await taken.engine.answer();
    const gone = make();
    gone.engine.handleIncoming(incoming({ botId: "gone", greeting }));
    await gone.engine.answer();
    for (const { engine, spoken, calls } of [taken, gone]) {
      expect(engine.getSnapshot().phase).toBe("declined");
      expect(spoken).toEqual([]);
      expect(calls).not.toContain("voiceStart");
    }
    expect(gone.engine.getSnapshot().error).toContain("już nie ma");
  });
});

describe("Claude talks in the session that called", () => {
  const ring = (talk: (id: string) => Promise<void>, agent = "claude") => {
    const did: string[] = [];
    const a = make({ backend: {
      agentCallAnswer: async (id) => id,
      agentCallTalk: (id) => { did.push(`talk ${id}`); return talk(id); },
      agentCallMute: async (id) => void did.push(`mute ${id}`),
      agentCallEnd: async (id) => void did.push(`end ${id}`),
    } });
    a.engine.handleIncoming(incoming({ agent, sessionSlug: "p", reason: "Testy przeszły." }));
    return { ...a, did };
  };

  it.each(["claude", "codex"])("%s says who it is before why it calls", async (agent) => {
    const a = make({ backend: { agentCallAnswer: async (id) => id, agentCallTalk: async () => {} } });
    const greeting = "Siema, tu bot z projektu sklep. Dzwonię, bo testy nie przeszły.";
    a.engine.handleIncoming(incoming({ agent, sessionSlug: "p", reason: "Testy nie przeszły.", greeting }));
    await a.engine.answer();
    expect(a.spoken.join(" ")).toContain(greeting);
    expect(a.engine.getSnapshot().lines[0].text).toBe(greeting);
  });

  it("says why it calls and, once it listens, that one can speak; Desk opens no microphone", async () => {
    const a = ring(async () => {});
    await a.engine.answer();
    expect(a.did).toEqual(["talk c1"]);
    expect(a.spoken).toEqual(["Testy przeszły.", "Słucham."]);
    expect(a.calls).not.toContain("voiceStart");

    a.engine.handleAgentTalk({ id: "c1", mode: "listening", text: "Ty: Popraw opis." });
    a.engine.handleAgentTalk({ id: "c1", mode: "speaking", text: "Claude: Już poprawiam." });
    a.engine.handleAgentTalk({ id: "other", mode: "listening", text: "Ty: Nie do mnie." });
    const s = a.engine.getSnapshot();
    expect(s.lines.map((l) => [l.role, l.text])).toEqual([["a", "Testy przeszły."], ["u", "Popraw opis."], ["a", "Już poprawiam."]]);
    expect(s.speaking).toBe(true);
    // Claude says its own words itself.
    expect(a.spoken).toHaveLength(2);

    a.engine.toggleMute();
    a.engine.end();
    expect(a.did).toEqual(["talk c1", "mute c1", "end c1"]);
    expect(a.calls).not.toContain("voiceStart");
  });

  it("ends here when Claude has hung up, and says why", async () => {
    const a = ring(async () => {});
    await a.engine.answer();
    a.engine.handleAgentTalk({ id: "c1", ended: true, text: "Claude rozłączył się po dłuższej ciszy." });
    expect(a.engine.getSnapshot().phase).toBe("ended");
    expect(a.engine.getSnapshot().error).toContain("ciszy");
  });

  it("without such a call it is Desk that listens and speaks, as with the other agents", async () => {
    const none = ring(async () => { throw "Rozmowy głosowe nie są dostępne."; });
    await none.engine.answer();
    expect(none.calls).toContain("voiceStart");
    expect(none.spoken).toEqual(["Testy przeszły."]);
    expect(none.engine.getSnapshot().error).toBeNull();

    const codex = ring(async () => {}, "codex");
    await codex.engine.answer();
    expect(codex.did).toEqual([]);
    expect(codex.calls).toContain("voiceStart");
  });

  it("hanging up while it connects opens no microphone afterwards", async () => {
    let fail!: (e: string) => void;
    const a = ring(() => new Promise<void>((_, no) => (fail = no)));
    const answering = a.engine.answer();
    await new Promise((r) => setTimeout(r, 0));
    a.engine.end();
    fail("Połączenie zakończone.");
    await answering;
    expect(a.calls).not.toContain("voiceStart");
  });
});

describe("managed calls keep the exact live session", () => {
  it.each(["claude", "codex", "agy", "opencode"])("replies by text to the %s call without opening a new chat or microphone", async (agent) => {
    const sent: [string, string][] = [];
    const a = make({ backend: {
      agentCallAnswer: async (id) => id,
      agentCallSay: async (id, text) => { sent.push([id, text]); return "Gotowe."; },
    } });
    const id = `call-${agent}`;
    a.engine.handleIncoming(incoming({ id, agent, sessionSlug: `session-${agent}` }));
    await a.engine.answer("Wyjaśnij wynik.");
    expect(sent).toEqual([[id, "Wyjaśnij wynik."]]);
    expect(a.created).toEqual([]);
    expect(a.calls).not.toContain("voiceStart");
    expect(a.spoken).toEqual([]);
    expect(a.engine.getSnapshot().lines.map((line) => line.text)).toContain("Gotowe.");
  });

  it("uses the same session and collects a timeout without resending the words", async () => {
    const sent: [string, string][] = [];
    const a=make({backend:{
      agentCallAnswer:async id=>id,
      agentCallSay:async(id,text)=>{sent.push([id,text]);if(text)throw "timeout";return "Gotowe.";},
    }});
    a.engine.handleIncoming(incoming({sessionSlug:"project-1"}));
    await a.engine.answer();
    expect(a.created).toEqual([]);
    await a.engine.sendUserMessage("Wyjaśnij wynik.");
    expect(sent).toEqual([["c1","Wyjaśnij wynik."],["c1",""]]);
    expect(a.engine.getSnapshot().lines.map(l=>l.text)).toContain("Gotowe.");
  });
  it("a longer job: says once that it is working, keeps waiting, and passes on what was added meanwhile", async () => {
    const sent: string[] = [];
    const said: string[] = [];
    let finish: () => void = () => {};
    const a = make({ backend: {
      agentCallAnswer: async (id) => id,
      voiceSpeak: async (text) => void said.push(text),
      agentCallSay: async (_id, text) => {
        sent.push(text);
        if (sent.length <= 9) throw "timeout";
        if (sent.length === 10) await new Promise<void>((r) => (finish = r));
        return "Zrobione.";
      },
    } });
    a.engine.handleIncoming(incoming({ sessionSlug: "p" }));
    await a.engine.answer();
    const job = a.engine.sendUserMessage("Popraw testy.");
    await new Promise((r) => setTimeout(r, 0));
    await a.engine.sendUserMessage("I dopisz opis.", true, true);
    expect(sent.filter(Boolean)).toEqual(["Popraw testy."]);
    finish();
    await job;
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.filter(Boolean)).toEqual(["Popraw testy.", "I dopisz opis."]);
    const working = "Pracuję nad tym. Możesz się rozłączyć, zadzwonię, gdy skończę.";
    expect(said).toEqual([working, "Zrobione.", "Zrobione."]);
    expect(a.engine.getSnapshot().error).toBeNull();
  });
  it("what was added to a job is not sent after hanging up", async () => {
    const sent: string[] = [];
    let finish: () => void = () => {};
    const a = make({ backend: {
      agentCallAnswer: async (id) => id,
      agentCallSay: async (_id, text) => { sent.push(text); await new Promise<void>((r) => (finish = r)); throw "Połączenie zakończone."; },
    } });
    a.engine.handleIncoming(incoming({ sessionSlug: "p" }));
    await a.engine.answer();
    const job = a.engine.sendUserMessage("Popraw testy.");
    await a.engine.sendUserMessage("I dopisz opis.");
    a.engine.end();
    finish();
    await job;
    expect(sent).toEqual(["Popraw testy."]);
    expect(a.engine.getSnapshot().error).toBeNull();
  });
  it("failed claim never starts a microphone or creates a substitute conversation",async()=>{
    const a=make({backend:{agentCallAnswer:async()=>{throw new Error("Sesja zakończona");}}});
    a.engine.handleIncoming(incoming({sessionSlug:"project-1"}));await a.engine.answer();
    expect(a.created).toEqual([]);expect(a.calls).not.toContain("voiceStart");
    expect(a.engine.getSnapshot().error).toContain("Sesja zakończona");
  });
  it("decline/later/end use the managed lifecycle and cannot approve a tool",async()=>{
    const actions:string[]=[];
    const b={agentCallFinish:async(id:string,status:string)=>void actions.push(id+":"+status),agentCallAnswer:async(id:string)=>id,agentCallEnd:async(id:string)=>void actions.push(id+":end")};
    const a=make({backend:b});a.engine.handleIncoming(incoming({sessionSlug:"p"}));a.engine.later();
    const d=make({backend:b});d.engine.handleIncoming(incoming({id:"d",sessionSlug:"p"}));d.engine.decline();
    const e=make({backend:b});e.engine.handleIncoming(incoming({id:"e",sessionSlug:"p"}));await e.engine.answer();e.engine.end();
    expect(actions).toEqual(["c1:later","d:declined","e:end"]);
    expect([...a.sent,...d.sent,...e.sent]).toEqual([]);
  });
});


it("a remote answer stops only the local ring and never declines the answered call",()=>{
 const actions:string[]=[];
 const a=make({backend:{agentCallFinish:async(id,status)=>void actions.push(id+status)}});
 a.engine.handleIncoming(incoming({sessionSlug:"project"}));
 a.engine.remoteHandled("other");expect(a.engine.getSnapshot().phase).toBe("ringing");
 a.engine.remoteHandled("c1");expect(a.engine.getSnapshot().phase).toBe("declined");
 expect(actions).toEqual([]);expect(a.dismissed).toEqual([]);
});
