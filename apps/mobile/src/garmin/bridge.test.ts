import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { GarminWatchTransport } from '../../modules/desk-garmin/src';
import { DeskRemoteError } from '../irohTransport';
import type { SavedHost, SavedHosts } from '../pairingStore';
import type { DeskTransport } from '../transport';
import { encodeAdpcmFrame } from './adpcm';
import { createGarminTranscriber, type PreparedGarminAudio } from './audioPipeline';
import { GarminBridge, type GarminVoiceCommand } from './bridge';
import {
  GARMIN_CHUNK_BYTES,
  GARMIN_MAX_AUDIO_MS,
  GARMIN_MAX_REPLY_BYTES,
  GARMIN_MAX_ST_BYTES,
  encodeBase64,
  utf8ByteLength,
  type PhoneToWatchMessage,
} from './protocol';
import type { ReassemblerTimerAdapter } from './reassembler';
import {
  computerShortId,
  toGarminDeskTransport,
  type GarminComputerEntry,
  type GarminComputerRegistry,
} from './router';

interface FakeWatch extends GarminWatchTransport {
  sent: PhoneToWatchMessage[];
  emit(raw: unknown): void;
}

function createFakeWatch(): FakeWatch {
  const sent: PhoneToWatchMessage[] = [];
  const listeners = new Set<(raw: unknown) => void>();
  return {
    sdkLinked: true,
    sent,
    async start() {
      return true;
    },
    async stop() {},
    async send(message) {
      sent.push(message as unknown as PhoneToWatchMessage);
      return true;
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(raw) {
      for (const l of listeners) l(raw);
    },
  };
}

class FakeTimer implements ReassemblerTimerAdapter {
  private nextId = 1;
  private tasks = new Map<number, { fn: () => void; at: number }>();
  now = 0;

  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = this.nextId++;
    this.tasks.set(id, { fn, at: this.now + ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(id: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(id as unknown as number);
  }

  advance(ms: number): void {
    this.now += ms;
    for (const [id, task] of [...this.tasks.entries()]) {
      if (task.at <= this.now) {
        this.tasks.delete(id);
        task.fn();
      }
    }
  }

  get pendingCount(): number {
    return this.tasks.size;
  }
}

function makeFakeDeskTransport(overrides: Partial<DeskTransport> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const answerPermission = vi.fn(async (id: string, allow: boolean) => {
    calls.push({ method: 'answerPermission', args: [id, allow] });
  });
  const transport: DeskTransport = {
    kind: 'iroh',
    listSessions: async () => [],
    getDeskInfo: async () => ({
      info: { name: 'Mac', os: 'macos', worktrees: 1, activeSessions: 1 },
      latencyMs: 12,
    }),
    readLines: async () => '',
    sendText: async () => {},
    listPermissions: async () => [],
    answerPermission,
    pair: async () => ({
      paired: true,
      device: { name: 'Phone', nodeId: 'n', pairedAt: 0, lastSeen: 0, terminalAccess: true, route: null },
    }),
    callStart: vi.fn(async (opts?: { project?: string | null; incomingId?: string | null }) => {
      calls.push({ method: 'callStart', args: [opts] });
      return { callId: 'call-voice-1', project: null, greeting: null };
    }),
    callSay: vi.fn(async (callId: string, text: string) => {
      calls.push({ method: 'callSay', args: [callId, text] });
      return 'Wszystkie testy przeszły bez błędów.';
    }),
    callEnd: vi.fn(async (callId: string) => {
      calls.push({ method: 'callEnd', args: [callId] });
    }),
    pendingCalls: async () => [],
    ...overrides,
  };
  return { transport, calls, answerPermission };
}

function makeHost(node: string, label?: string): SavedHost {
  return { node, relay: 'https://relay.example', addrs: [], ...(label ? { label } : {}) };
}

function makeOggPayload(totalBytes: number): Uint8Array {
  const out = new Uint8Array(Math.max(4, totalBytes));
  // OggS magic header
  out[0] = 0x4f;
  out[1] = 0x67;
  out[2] = 0x67;
  out[3] = 0x53;
  for (let i = 4; i < out.length; i++) {
    out[i] = (i * 37) & 0xff;
  }
  return out;
}

function sliceChunks(bytes: Uint8Array, chunkSize = GARMIN_CHUNK_BYTES): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let off = 0; off < bytes.byteLength; off += chunkSize) {
    parts.push(bytes.subarray(off, Math.min(off + chunkSize, bytes.byteLength)));
  }
  return parts;
}

describe('GarminBridge protocol, chunking, routing and security', () => {
  it('reassembles 448 B chunks with duplicates and out-of-order delivery, sending exact ACKs and voice reply', async () => {
    const watch = createFakeWatch();
    const pc1 = makeFakeDeskTransport();
    const host1 = makeHost('a1b2c3d499999999', 'Mac Studio Biuro');
    const registry: GarminComputerRegistry = {
      activeNode: host1.node,
      computers: [
        { host: host1, name: 'Mac Studio Biuro', online: true, working: 1, transport: toGarminDeskTransport(pc1.transport) },
      ],
    };

    const receivedAudio: PreparedGarminAudio[] = [];
    const bridge = new GarminBridge({
      watch,
      getRegistry: () => registry,
      transcriber: createGarminTranscriber({
        desktopStt: async (audio) => {
          receivedAudio.push(audio);
          return 'Sprawdź, czy przeszły testy.';
        },
      }),
    });

    // 3 chunks: 448 + 448 + 104 = 1000 B Ogg/Opus
    const payload = makeOggPayload(1000);
    const chunks = sliceChunks(payload, GARMIN_CHUNK_BYTES);
    expect(chunks.map((c) => c.byteLength)).toEqual([448, 448, 104]);

    await bridge.handleRawMessage({ t: 'b', s: 'g1', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    // Duplicate "b" must be idempotent
    await bridge.handleRawMessage({ t: 'b', s: 'g1', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    // Out-of-order: chunk 2 arrives before chunk 0 and 1, and chunk 0 is duplicated (base64 + Uint8Array)
    await bridge.handleRawMessage({ t: 'd', s: 'g1', i: 2, b: chunks[2] });
    await bridge.handleRawMessage({ t: 'd', s: 'g1', i: 0, b: { b64: encodeBase64(chunks[0]!) } });
    await bridge.handleRawMessage({ t: 'd', s: 'g1', i: 0, b: chunks[0] }); // duplicate
    await bridge.handleRawMessage({ t: 'd', s: 'g1', i: 1, b: chunks[1] });
    await bridge.handleRawMessage({ t: 'e', s: 'g1', n: 3, ms: 4200 });
    // Duplicate "e" retry must re-ACK without running a second agent turn
    await bridge.handleRawMessage({ t: 'e', s: 'g1', n: 3, ms: 4200 });

    expect(receivedAudio).toHaveLength(1);
    expect(receivedAudio[0]!.rawBytes).toEqual(payload);
    expect(pc1.transport.callStart).toHaveBeenCalledTimes(1);
    expect(pc1.transport.callSay).toHaveBeenCalledWith('call-voice-1', 'Sprawdź, czy przeszły testy.');
    expect(pc1.transport.callEnd).toHaveBeenCalledWith('call-voice-1');

    // Verify exact ACK sequence + progress + ok reply + duplicate-e ACK
    const acks = watch.sent.filter((m) => m.t === 'k');
    expect(acks).toEqual([
      { t: 'k', s: 'g1', i: -1 },
      { t: 'k', s: 'g1', i: -1 },
      { t: 'k', s: 'g1', i: 2 },
      { t: 'k', s: 'g1', i: 0 },
      { t: 'k', s: 'g1', i: 0 },
      { t: 'k', s: 'g1', i: 1 },
      { t: 'k', s: 'g1', i: 3 },
      { t: 'k', s: 'g1', i: 3 },
    ]);

    const progress = watch.sent.filter((m) => m.t === 'pr');
    expect(progress).toEqual([
      { t: 'pr', s: 'g1', ph: 'stt' },
      { t: 'pr', s: 'g1', ph: 'agent', tx: 'Sprawdź, czy przeszły testy.' },
    ]);

    const reply = watch.sent.find((m) => m.t === 'ok');
    expect(reply).toEqual({
      t: 'ok',
      s: 'g1',
      ag: 'Desk',
      cl: 'desk',
      hd: 'Sprawdź, czy przeszły testy.',
      tx: 'Wszystkie testy przeszły bez błędów.',
      tr: 0,
      ap: 0,
    });
  });

  it('decodes Plan B 4-bit IMA ADPCM -> 16 kHz PCM/WAV and falls back from desktop STT to phone STT', async () => {
    const watch = createFakeWatch();
    const pc1 = makeFakeDeskTransport();
    const host1 = makeHost('11223344aabbccdd', 'ThinkPad');
    const registry: GarminComputerRegistry = {
      activeNode: host1.node,
      computers: [
        { host: host1, name: 'ThinkPad', online: true, working: 0, transport: toGarminDeskTransport(pc1.transport) },
      ],
    };

    const samples = new Int16Array(400);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.round(Math.sin(i * 0.25) * 9000);
    }
    const adpcmBytes = encodeAdpcmFrame(samples);

    let phoneReceived: PreparedGarminAudio | null = null;
    const bridge = new GarminBridge({
      watch,
      getRegistry: () => registry,
      transcriber: createGarminTranscriber({
        desktopStt: async () => {
          throw new DeskRemoteError('unavailable', 'TinyASR model not installed');
        },
        phoneStt: async (audio) => {
          phoneReceived = audio;
          return 'Otwórz podsumowanie dnia';
        },
      }),
    });

    const chunks = sliceChunks(adpcmBytes, GARMIN_CHUNK_BYTES);
    await bridge.handleRawMessage({ t: 'b', s: 'g2', c: '', f: 'adpcm', sr: 8000, dst: 'voice' });
    for (let i = 0; i < chunks.length; i++) {
      await bridge.handleRawMessage({ t: 'd', s: 'g2', i, b: chunks[i] });
    }
    await bridge.handleRawMessage({ t: 'e', s: 'g2', n: chunks.length, ms: 2500 });

    expect(phoneReceived).not.toBeNull();
    expect(phoneReceived!.format).toBe('adpcm');
    expect(phoneReceived!.pcm16?.length).toBe(400);
    expect(phoneReceived!.pcm16At16k?.length).toBe(800); // resampled 8 kHz -> 16 kHz
    expect(phoneReceived!.wavBytes?.byteLength).toBe(44 + 800 * 2);
    expect(pc1.transport.callSay).toHaveBeenCalledWith('call-voice-1', 'Otwórz podsumowanie dnia');
    expect(watch.sent.some((m) => m.t === 'ok' && m.s === 'g2')).toBe(true);
  });

  it('enforces chunk byte limit (448 B), total audio size limit, 20 s duration limit, missing chunks, and idle timeout', async () => {
    const watch = createFakeWatch();
    const timer = new FakeTimer();
    const pc1 = makeFakeDeskTransport();
    const host1 = makeHost('a1b2c3d411111111', 'Mac');
    const registry: GarminComputerRegistry = {
      activeNode: host1.node,
      computers: [{ host: host1, name: 'Mac', online: true, working: 0, transport: toGarminDeskTransport(pc1.transport) }],
    };

    const bridge = new GarminBridge({
      watch,
      getRegistry: () => registry,
      reassemblerOptions: {
        maxChunkBytes: GARMIN_CHUNK_BYTES,
        maxAudioBytes: 800,
        maxAudioMs: GARMIN_MAX_AUDIO_MS,
        sessionTimeoutMs: 5000,
        timer,
      },
      transcriber: createGarminTranscriber({ phoneStt: async () => 'test' }),
    });

    // 1) Oversized chunk (> 448 B)
    await bridge.handleRawMessage({ t: 'b', s: 's-big-chunk', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 's-big-chunk', i: 0, b: new Uint8Array(449) });
    expect(watch.sent.at(-1)).toMatchObject({ t: 'er', s: 's-big-chunk', cd: 'AUDIO_TOO_LARGE' });

    // 2) Total size exceeded (> 800 B across valid 448 B chunks)
    await bridge.handleRawMessage({ t: 'b', s: 's-big-total', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 's-big-total', i: 0, b: new Uint8Array(448) });
    await bridge.handleRawMessage({ t: 'd', s: 's-big-total', i: 1, b: new Uint8Array(448) });
    expect(watch.sent.at(-1)).toMatchObject({ t: 'er', s: 's-big-total', cd: 'AUDIO_TOO_LARGE' });

    // 3) Duration > 20 s
    await bridge.handleRawMessage({ t: 'b', s: 's-long', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 's-long', i: 0, b: makeOggPayload(100) });
    await bridge.handleRawMessage({ t: 'e', s: 's-long', n: 1, ms: GARMIN_MAX_AUDIO_MS + 1 });
    expect(watch.sent.at(-1)).toMatchObject({ t: 'er', s: 's-long', cd: 'AUDIO_TOO_LONG' });

    // 4) Missing chunk gap on "e"
    await bridge.handleRawMessage({ t: 'b', s: 's-gap', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 's-gap', i: 0, b: makeOggPayload(100) });
    await bridge.handleRawMessage({ t: 'd', s: 's-gap', i: 2, b: new Uint8Array(100) });
    await bridge.handleRawMessage({ t: 'e', s: 's-gap', n: 3, ms: 1500 });
    expect(watch.sent.at(-1)).toMatchObject({ t: 'er', s: 's-gap', cd: 'CHUNK_MISSING' });

    // 5) Idle timeout
    await bridge.handleRawMessage({ t: 'b', s: 's-timeout', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    expect(timer.pendingCount).toBe(1);
    timer.advance(4999);
    expect(watch.sent.some((m) => m.t === 'er' && m.s === 's-timeout')).toBe(false);
    timer.advance(1);
    expect(watch.sent.at(-1)).toMatchObject({ t: 'er', s: 's-timeout', cd: 'SESSION_TIMEOUT' });
    expect(timer.pendingCount).toBe(0);

    // None of the rejected sessions ever dialed Desk
    expect(pc1.transport.callStart).not.toHaveBeenCalled();
  });

  it('routes strictly to selected pcId across multiple computers and NEVER silently falls back on unknown/unpaired PC', async () => {
    const watch = createFakeWatch();
    const pc1 = makeFakeDeskTransport();
    const pc2 = makeFakeDeskTransport({
      callSay: vi.fn(async () => 'Odpowiedź z ThinkPada w domu.'),
    });
    const pc3 = makeFakeDeskTransport();

    const host1 = makeHost('aaaa111100000001', 'Mac Studio Biuro');
    const host2 = makeHost('bbbb222200000002', 'ThinkPad Dom');
    const host3 = makeHost('cccc333300000003', 'Serwer WSL');

    let savedHosts: SavedHosts = { hosts: [host1, host2, host3], at: host1.node };
    const registry: GarminComputerRegistry = {
      activeNode: host1.node,
      computers: [
        { host: host1, name: 'Mac Studio Biuro', online: true, working: 0, transport: toGarminDeskTransport(pc1.transport) },
        { host: host2, name: 'ThinkPad Dom', online: true, working: 2, transport: toGarminDeskTransport(pc2.transport) },
        { host: host3, name: 'Serwer WSL', online: false, working: 0, transport: toGarminDeskTransport(pc3.transport) },
      ],
    };

    const dispatched: GarminVoiceCommand[] = [];
    const bridge = new GarminBridge({
      watch,
      getRegistry: () => registry,
      verifyPairingStore: async () => savedHosts,
      transcriber: createGarminTranscriber({ phoneStt: async () => 'Uruchom testy integracyjne' }),
      dispatchVoiceCommand: async (command, computer) => {
        dispatched.push(command);
        const started = await computer.transport.callStart({ project: null });
        const text = await computer.transport.callSay(started.callId, command.text);
        await computer.transport.callEnd(started.callId);
        return { agentName: 'Claude', agentBrand: 'claude', bodyText: text, needsApproval: false };
      },
    });

    // "hi" returns compact computer list < 450 B
    await bridge.handleRawMessage({ t: 'hi', v: 1, cap: ['opus'], src: 'garmin' });
    const stMsg = watch.sent.find((m) => m.t === 'st');
    expect(stMsg).toBeDefined();
    expect(utf8ByteLength(JSON.stringify(stMsg))).toBeLessThan(GARMIN_MAX_ST_BYTES);
    expect(stMsg).toMatchObject({
      t: 'st',
      a: 0,
      p: [
        ['aaaa1111', 'Mac Studio Biuro', 1, 0, 'Połączony · gotowy'],
        ['bbbb2222', 'ThinkPad Dom', 1, 2, 'Połączony · 2 pracują'],
        ['cccc3333', 'Serwer WSL', 0, 0, 'Offline'],
      ],
    });

    // 1) Explicit selection of PC #2 (NOT active PC #1!) routes strictly to PC #2 with voice: true
    await bridge.handleRawMessage({ t: 'b', s: 'g-pc2', c: computerShortId(host2.node), f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 'g-pc2', i: 0, b: makeOggPayload(120) });
    await bridge.handleRawMessage({ t: 'e', s: 'g-pc2', n: 1, ms: 2000 });

    expect(dispatched).toEqual([
      {
        sessionId: 'g-pc2',
        pcNode: host2.node,
        text: 'Uruchom testy integracyjne',
        voice: true,
        destination: 'voice',
        source: 'garmin',
      },
    ]);
    expect(pc2.transport.callStart).toHaveBeenCalledTimes(1);
    expect(pc1.transport.callStart).not.toHaveBeenCalled();

    // 2) Unknown pcId -> immediate PC_UNKNOWN + fresh "st", ZERO calls to PC #1 or PC #2!
    watch.sent.length = 0;
    await bridge.handleRawMessage({ t: 'b', s: 'g-unknown', c: 'deadbeef', f: 'opus', sr: 16000, dst: 'voice' });
    expect(watch.sent[0]).toMatchObject({ t: 'er', s: 'g-unknown', cd: 'PC_UNKNOWN' });
    expect(watch.sent[1]).toMatchObject({ t: 'st' });
    expect(pc1.transport.callStart).not.toHaveBeenCalled();
    expect(pc2.transport.callStart).toHaveBeenCalledTimes(1);

    // 3) Offline PC #3 -> immediate IROH_UNREACHABLE, never falls back to online PC #1!
    watch.sent.length = 0;
    await bridge.handleRawMessage({ t: 'b', s: 'g-off', c: 'cccc3333', f: 'opus', sr: 16000, dst: 'voice' });
    expect(watch.sent[0]).toMatchObject({ t: 'er', s: 'g-off', cd: 'IROH_UNREACHABLE' });
    expect(pc1.transport.callStart).not.toHaveBeenCalled();
    expect(pc3.transport.callStart).not.toHaveBeenCalled();

    // 4) Host removed from pairingStore -> rejected as PC_UNKNOWN even if still cached in memory
    savedHosts = { hosts: [host1], at: host1.node };
    watch.sent.length = 0;
    await bridge.handleRawMessage({ t: 'b', s: 'g-unpaired', c: 'bbbb2222', f: 'opus', sr: 16000, dst: 'voice' });
    expect(watch.sent[0]).toMatchObject({ t: 'er', s: 'g-unpaired', cd: 'PC_UNKNOWN' });
    expect(pc1.transport.callStart).not.toHaveBeenCalled();
    expect(pc2.transport.callStart).toHaveBeenCalledTimes(1);
  });

  it('hard-blocks consent approval/rejection from watch and returns ap:1 phone-only notice on ConsentCard', async () => {
    const watch = createFakeWatch();
    let permPoll = 0;
    const pc1 = makeFakeDeskTransport({
      listPermissions: vi.fn(async () => {
        permPoll += 1;
        // Before callSay: no pending requests. After callSay: a new ConsentCard awaits on phone.
        if (permPoll === 1) return [];
        return [
          {
            id: 'perm-42',
            slug: 'talk:1',
            tool: 'Bash',
            message: 'rm -rf build/',
            ts: 1000,
          },
        ];
      }),
      callSay: vi.fn(async () => ''),
    });

    const host1 = makeHost('a1b2c3d499999999', 'Mac Studio');
    const safeTransport = toGarminDeskTransport(pc1.transport);

    // Runtime defense in depth: restricted transport NEVER exposes answerPermission or act
    expect('answerPermission' in safeTransport).toBe(false);
    expect('act' in safeTransport).toBe(false);

    const bridge = new GarminBridge({
      watch,
      getRegistry: () => ({
        activeNode: host1.node,
        computers: [{ host: host1, name: 'Mac Studio', online: true, working: 1, transport: safeTransport }],
      }),
      transcriber: createGarminTranscriber({ phoneStt: async () => 'Wyczyść katalog build' }),
    });

    // 1) Forged watch messages trying to approve or reject a consent are hard-rejected
    for (const forged of [
      { t: 'answer', s: 'g-a', request: 'perm-42', allow: true },
      { t: 'approve', s: 'g-b', id: 'perm-42' },
      { t: 'deny', s: 'g-c', id: 'perm-42' },
      { t: 'consent', s: 'g-d', allow: false },
      { t: 'answerPermission', s: 'g-e', id: 'perm-42', allow: true },
      { t: 'b', s: 'g-f', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice', allow: true },
    ]) {
      await bridge.handleRawMessage(forged);
      expect(watch.sent.at(-1)).toMatchObject({ t: 'er', cd: 'CONSENT_FORBIDDEN' });
    }
    expect(pc1.answerPermission).not.toHaveBeenCalled();

    // 2) Legitimate voice command that triggers a ConsentCard returns ap:1 directing to phone
    watch.sent.length = 0;
    await bridge.handleRawMessage({ t: 'b', s: 'g-consent', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 'g-consent', i: 0, b: makeOggPayload(100) });
    await bridge.handleRawMessage({ t: 'e', s: 'g-consent', n: 1, ms: 1800 });

    const okMsg = watch.sent.find((m) => m.t === 'ok');
    expect(okMsg).toMatchObject({
      t: 'ok',
      s: 'g-consent',
      ap: 1,
    });
    expect(okMsg?.t === 'ok' && okMsg.tx).toContain('telefonie');
    expect(pc1.answerPermission).not.toHaveBeenCalled();
  });

  it('truncates long UTF-8 Polish replies to <= 220 bytes and supports mid-session cancel ("x")', async () => {
    const watch = createFakeWatch();
    const longPolish = 'Zażółć gęślą jaźń — '.repeat(25);
    const pc1 = makeFakeDeskTransport({
      callSay: vi.fn(async () => longPolish),
    });
    const host1 = makeHost('a1b2c3d499999999', 'Mac');
    const registry: GarminComputerRegistry = {
      activeNode: host1.node,
      computers: [{ host: host1, name: 'Mac', online: true, working: 0, transport: toGarminDeskTransport(pc1.transport) }],
    };

    const bridge = new GarminBridge({
      watch,
      getRegistry: () => registry,
      transcriber: createGarminTranscriber({ phoneStt: async () => 'Podsumuj raport' }),
    });

    // Long reply UTF-8 byte boundary truncation
    await bridge.handleRawMessage({ t: 'b', s: 'g-trunc', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 'g-trunc', i: 0, b: makeOggPayload(80) });
    await bridge.handleRawMessage({ t: 'e', s: 'g-trunc', n: 1, ms: 1200 });

    const okMsg = watch.sent.find((m) => m.t === 'ok');
    expect(okMsg?.t).toBe('ok');
    if (okMsg?.t === 'ok') {
      expect(okMsg.tr).toBe(1);
      expect(utf8ByteLength(okMsg.tx)).toBeLessThanOrEqual(GARMIN_MAX_REPLY_BYTES);
      expect(okMsg.tx.endsWith('…')).toBe(true);
    }

    // Cancel ("x") mid-transfer discards buffer with NO ACK and never dials Desk
    watch.sent.length = 0;
    const callsBefore = (pc1.transport.callStart as ReturnType<typeof vi.fn>).mock.calls.length;
    await bridge.handleRawMessage({ t: 'b', s: 'g-cancel', c: 'a1b2c3d4', f: 'opus', sr: 16000, dst: 'voice' });
    await bridge.handleRawMessage({ t: 'd', s: 'g-cancel', i: 0, b: makeOggPayload(80) });
    watch.sent.length = 0;
    await bridge.handleRawMessage({ t: 'x', s: 'g-cancel' });
    expect(watch.sent).toEqual([]); // "x" requires no ACK
    expect((pc1.transport.callStart as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
  });

  it('keeps native desk-garmin module buildable without external Connect IQ SDK binaries', () => {
    const modRoot = resolve(import.meta.dirname, '../../modules/desk-garmin');
    const gradle = readFileSync(resolve(modRoot, 'android/build.gradle'), 'utf8');
    const kotlin = readFileSync(
      resolve(modRoot, 'android/src/main/java/expo/modules/deskgarmin/DeskGarminModule.kt'),
      'utf8',
    );
    const podspec = readFileSync(resolve(modRoot, 'ios/DeskGarmin.podspec'), 'utf8');
    const swift = readFileSync(resolve(modRoot, 'ios/DeskGarminModule.swift'), 'utf8');

    expect(gradle).toContain("fileTree(dir: 'libs'");
    expect(kotlin).not.toContain('import com.garmin.');
    expect(kotlin).not.toContain('app.desk2.mobile');
    expect(podspec).toContain("File.exist?(connect_iq_framework)");
    expect(swift).toContain('#if canImport(ConnectIQ)');
  });
});
