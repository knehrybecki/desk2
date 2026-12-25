import { describe, expect, it } from 'vitest';
import {
  callNotificationId,
  callReducer,
  extractSpokenChunks,
  isFatalCallError,
  isNotAdmitted,
  isTurnTimeout,
  parseDeskOpenChatUrl,
  rememberRing,
  ringKey,
  ringIdFromNotificationData,
  initialCallState,
  MAX_SPOKEN_CHUNK,
  nextPollDelay,
  POLL_BASE_MS,
  POLL_MAX_MS,
  splitSentences,
  type CallEvent,
  type CallState,
  type PendingRing,
} from './callLogic';

const ring: PendingRing = {
  id: 'ring-1',
  title: 'Deploy',
  reason: 'Gotowe do wdrożenia. Potrzebuję zgody.',
  project: '/p/app',
  initialPrompt: null,
};

function run(events: CallEvent[], from: CallState = initialCallState()): CallState {
  return events.reduce(callReducer, from);
}

describe('call state machine', () => {
  it('walks a whole call: ring, answer, greeting, turn, hang up', () => {
    let s = run([{ type: 'ring', ring }]);
    expect(s.phase).toBe('ringing');
    expect(s.ring?.id).toBe('ring-1');
    s = run([{ type: 'answer' }], s);
    expect(s.phase).toBe('connecting');
    s = run([{ type: 'connected', callId: 'c1', greeting: 'Cześć.' }], s);
    expect(s.phase).toBe('speaking');
    expect(s.callId).toBe('c1');
    expect(s.lines.map((l) => [l.who, l.text])).toEqual([['a', 'Cześć.']]);
    s = run([{ type: 'spoken' }], s);
    expect(s.phase).toBe('listening');
    s = run([{ type: 'heard', text: '  Zatwierdzam ' }], s);
    expect(s.phase).toBe('thinking');
    expect(s.lines.at(-1)).toMatchObject({ who: 'u', text: 'Zatwierdzam' });
    s = run([{ type: 'reply', text: 'Ruszyło.' }], s);
    expect(s.phase).toBe('speaking');
    s = run([{ type: 'spoken' }, { type: 'end' }], s);
    expect(s.phase).toBe('ended');
  });

  it('listens right away when the agent has no greeting', () => {
    const s = run([{ type: 'ring', ring: null }, { type: 'answer' }, { type: 'connected', callId: 'c', greeting: null }]);
    expect(s.phase).toBe('listening');
    expect(s.lines).toEqual([]);
  });

  it('gives every line its own id', () => {
    const s = run([
      { type: 'ring', ring: null },
      { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: 'a' },
      { type: 'spoken' },
      { type: 'heard', text: 'b' },
      { type: 'reply', text: 'c' },
    ]);
    expect(new Set(s.lines.map((l) => l.id)).size).toBe(3);
  });

  it('ignores empty speech and speech while muted or not listening', () => {
    const live = run([{ type: 'ring', ring: null }, { type: 'answer' }, { type: 'connected', callId: 'c', greeting: null }]);
    expect(run([{ type: 'heard', text: '   ' }], live)).toBe(live);
    const muted = run([{ type: 'toggle_mute' }], live);
    expect(muted.muted).toBe(true);
    expect(run([{ type: 'heard', text: 'hej' }], muted).phase).toBe('listening');
    const thinking = run([{ type: 'heard', text: 'hej' }], live);
    expect(run([{ type: 'heard', text: 'druga' }], thinking)).toBe(thinking);
  });

  it('barge-in stops the agent talking and goes back to listening', () => {
    const speaking = run([
      { type: 'ring', ring: null },
      { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: 'Długie powitanie.' },
    ]);
    expect(speaking.phase).toBe('speaking');
    expect(run([{ type: 'barge_in' }], speaking).phase).toBe('listening');
    const listening = run([{ type: 'barge_in' }], speaking);
    expect(run([{ type: 'barge_in' }], listening)).toBe(listening);
  });

  it('an empty reply returns to listening instead of a silent speaking phase', () => {
    const thinking = run([
      { type: 'ring', ring: null }, { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: null },
      { type: 'heard', text: 'hej' },
    ]);
    const s = run([{ type: 'reply', text: '  ' }], thinking);
    expect(s.phase).toBe('listening');
    expect(s.lines).toHaveLength(1);
  });

  it('a failed turn keeps the call and says why; a failed start ends it', () => {
    const thinking = run([
      { type: 'ring', ring: null }, { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: null },
      { type: 'heard', text: 'hej' },
    ]);
    const s = run([{ type: 'fail', message: 'timeout' }], thinking);
    expect(s.phase).toBe('listening');
    expect(s.error).toBe('timeout');
    expect(run([{ type: 'heard', text: 'jeszcze raz' }], s).error).toBeNull();
    const connecting = run([{ type: 'ring', ring: null }, { type: 'answer' }]);
    const failed = run([{ type: 'fail', message: 'nie ma połączenia' }], connecting);
    expect(failed.phase).toBe('ended');
    expect(failed.error).toBe('nie ma połączenia');
  });

  it('a second ring does not replace a call in progress; decline ends the ring', () => {
    const ringing = run([{ type: 'ring', ring }]);
    expect(run([{ type: 'ring', ring: { ...ring, id: 'ring-2' } }], ringing)).toBe(ringing);
    expect(run([{ type: 'decline' }], ringing).phase).toBe('ended');
    expect(run([{ type: 'reset' }, { type: 'decline' }], ringing).phase).toBe('idle');
  });

  it('a ring withdrawn by the desktop stops ringing only when it is that ring', () => {
    const ringing = run([{ type: 'ring', ring }]);
    expect(run([{ type: 'ring_gone', id: 'other' }], ringing)).toBe(ringing);
    expect(run([{ type: 'ring_gone', id: 'ring-1' }], ringing).phase).toBe('ended');
  });

  it('events that do not fit the phase are ignored', () => {
    const idle = initialCallState();
    for (const e of [{ type: 'answer' }, { type: 'spoken' }, { type: 'reply', text: 'x' }, { type: 'end' }] as CallEvent[]) {
      expect(run([e], idle)).toBe(idle);
    }
  });

  it('tick counts seconds only while the call is live', () => {
    const live = run([{ type: 'ring', ring: null }, { type: 'answer' }, { type: 'connected', callId: 'c', greeting: null }]);
    expect(run([{ type: 'tick' }, { type: 'tick' }], live).sec).toBe(2);
    expect(run([{ type: 'tick' }], initialCallState()).sec).toBe(0);
    expect(run([{ type: 'tick' }, { type: 'end' }, { type: 'tick' }], live).sec).toBe(1);
  });
});

const connected = (greeting: string | null = null) => run([{ type: 'ring', ring: null }, { type: 'answer' }, { type: 'connected', callId: 'c', greeting }]);

describe('what the screen shows of a call', () => {
  it('keeps the words that are still being said, only while it listens', () => {
    const live = connected();
    const saying = run([{ type: 'interim', text: ' Sprawdź te ' }], live);
    expect(saying.heard).toBe('Sprawdź te');
    expect(run([{ type: 'heard', text: 'Sprawdź testy' }], saying).heard).toBe('');
    const thinking = run([{ type: 'heard', text: 'hej' }], live);
    expect(run([{ type: 'interim', text: 'echo' }], thinking)).toBe(thinking);
    expect(run([{ type: 'toggle_mute' }], saying).heard).toBe('');
    expect(run([{ type: 'typing', on: true }], saying).heard).toBe('');
  });

  it('while the user types it stops reading, takes typed words also when muted and none from the microphone', () => {
    const speaking = run([{ type: 'toggle_mute' }], connected('Długie powitanie.'));
    const typing = run([{ type: 'typing', on: true }], speaking);
    expect(typing).toMatchObject({ phase: 'listening', typing: true });
    expect(run([{ type: 'heard', text: 'z mikrofonu' }], typing)).toBe(typing);
    const sent = run([{ type: 'heard', text: 'napisane', typed: true }], typing);
    expect(sent.phase).toBe('thinking');
    expect(sent.lines.at(-1)).toMatchObject({ who: 'u', text: 'napisane' });
    expect(run([{ type: 'typing', on: false }], sent).typing).toBe(false);
  });

  it('a job that goes on keeps thinking when the user starts to type', () => {
    const working = run([{ type: 'heard', text: 'hej' }, { type: 'working', text: 'Pracuję.' }], connected());
    expect(run([{ type: 'typing', on: true }], working).phase).toBe('thinking');
  });

  it('remembers that the reading was stopped, until the next words', () => {
    const stopped = run([{ type: 'barge_in' }], connected('Powitanie.'));
    expect(stopped.cut).toBe(true);
    expect(run([{ type: 'heard', text: 'dalej' }], stopped).cut).toBe(false);
    expect(run([{ type: 'spoken' }], connected('Powitanie.')).cut).toBe(false);
  });

  it('counts how long it has been thinking', () => {
    const s = run([{ type: 'tick' }, { type: 'tick' }, { type: 'heard', text: 'hej' }, { type: 'tick' }, { type: 'tick' }, { type: 'tick' }], connected());
    expect(s.sec - s.since).toBe(3);
  });

  it('a turn that is still running can be collected, refused words can be sent again, without a second line', () => {
    const thinking = run([{ type: 'heard', text: 'hej' }], connected());
    const late = run([{ type: 'fail', message: 'slow', again: 'collect' }], thinking);
    expect(late).toMatchObject({ phase: 'listening', error: 'slow', again: 'collect' });
    const again = run([{ type: 'retry' }], late);
    expect(again).toMatchObject({ phase: 'thinking', error: null, again: null });
    expect(again.lines).toHaveLength(1);
    expect(run([{ type: 'dismiss' }], late)).toMatchObject({ phase: 'listening', error: null, again: null });
    expect(run([{ type: 'retry' }], thinking)).toBe(thinking);
    expect(run([{ type: 'heard', text: 'inne' }], late)).toMatchObject({ error: null, again: null });
  });

  it('says why a call never began, so the screen can offer a way out', () => {
    const connecting = run([{ type: 'ring', ring: null }, { type: 'answer' }]);
    expect(run([{ type: 'fail', message: 'x', failure: 'offline' }], connecting)).toMatchObject({ phase: 'ended', failure: 'offline' });
    expect(run([{ type: 'fail', message: 'x', failure: 'mic' }], connecting)).toMatchObject({ phase: 'ended', failure: 'mic' });
  });
});

describe('splitSentences', () => {
  it('splits on sentence ends and keeps Polish abbreviations together', () => {
    expect(splitSentences('Gotowe. Uruchomiłem testy! Czy wdrożyć?')).toEqual([
      'Gotowe.',
      'Uruchomiłem testy!',
      'Czy wdrożyć?',
    ]);
    expect(splitSentences('Poprawiłem np. plik config i itd. resztę. Dalej.')).toEqual([
      'Poprawiłem np. plik config i itd. resztę.',
      'Dalej.',
    ]);
  });

  it('does not split decimals, versions or file names', () => {
    expect(splitSentences('Wersja 1.2.3 działa, plik app.tsx też. Koniec.')).toEqual([
      'Wersja 1.2.3 działa, plik app.tsx też.',
      'Koniec.',
    ]);
  });

  it('drops markdown and code that should not be read aloud', () => {
    expect(splitSentences('**Gotowe** i [link](http://x.y). ```\nrm -rf\n``` Użyj `pnpm test`.')).toEqual([
      'Gotowe i link.',
      'Użyj pnpm test.',
    ]);
    expect(splitSentences('# Nagłówek\n- punkt pierwszy\n- punkt drugi')).toEqual([
      'Nagłówek.',
      'punkt pierwszy.',
      'punkt drugi.',
    ]);
  });

  it('cuts overlong sentences at spaces and never returns blanks', () => {
    const long = Array.from({ length: 80 }, (_, i) => `słowo${i}`).join(' ');
    const parts = splitSentences(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= MAX_SPOKEN_CHUNK && p.trim() === p)).toBe(true);
    expect(parts.join(' ')).toBe(long);
    expect(splitSentences('  \n ')).toEqual([]);
  });
});

describe('nextPollDelay', () => {
  it('polls at the base rate when healthy and backs off on failures up to a cap', () => {
    expect(nextPollDelay(0)).toBe(POLL_BASE_MS);
    expect(nextPollDelay(1)).toBe(POLL_BASE_MS * 2);
    expect(nextPollDelay(2)).toBe(POLL_BASE_MS * 4);
    expect(nextPollDelay(50)).toBe(POLL_MAX_MS);
  });

  it('slows down in the background but does not stop', () => {
    expect(nextPollDelay(0, { background: true })).toBeGreaterThan(POLL_BASE_MS);
    expect(nextPollDelay(50, { background: true })).toBe(POLL_MAX_MS);
  });
});

describe('call notifications and turn waits', () => {
  it('tells a call notification from any other and recovers the ring id', () => {
    expect(callNotificationId('r1')).toBe('incoming-call:r1');
    expect(ringIdFromNotificationData({ kind: 'incoming-call', ringId: 'r1' })).toBe('r1');
    expect(ringIdFromNotificationData({ kind: 'approval', ringId: 'r1' })).toBeNull();
    expect(ringIdFromNotificationData({ kind: 'incoming-call', ringId: '' })).toBeNull();
    expect(ringIdFromNotificationData(null)).toBeNull();
    expect(ringIdFromNotificationData('x')).toBeNull();
    expect(parseDeskOpenChatUrl('desk://open?chat=my-session')).toBe('my-session');
    expect(parseDeskOpenChatUrl('desk://open?chat=bot%3Ab1')).toBe('bot:b1');
    expect(parseDeskOpenChatUrl('desk://notifications')).toBeNull();
    expect(parseDeskOpenChatUrl('desk://open?chat=bad%0Aline')).toBeNull();
    expect(parseDeskOpenChatUrl('https://example.test')).toBeNull();
  });

  it('a timeout or collecting code means keep waiting for the turn', () => {
    expect(isTurnTimeout({ code: 'timeout' })).toBe(true);
    expect(isTurnTimeout({ code: 'collecting' })).toBe(true);
    expect(isTurnTimeout({ code: 'busy' })).toBe(false); // refused words are not an accepted turn
    expect(isTurnTimeout({ code: 'unreachable' })).toBe(false);
    expect(isTurnTimeout(new Error('timeout'))).toBe(false);
    expect(isTurnTimeout(null)).toBe(false);
  });

  it('refused words, gone calls and withdrawn access are told apart', () => {
    expect(isNotAdmitted({ code: 'busy' })).toBe(true);
    expect(isNotAdmitted({ code: 'timeout' })).toBe(false);
    for (const code of ['no_call', 'forbidden', 'unauthorized', 'not_paired', 'stopped']) {
      expect(isFatalCallError({ code })).toBe(true);
    }
    for (const code of ['timeout', 'busy', 'locked', 'unreachable']) expect(isFatalCallError({ code })).toBe(false);
  });

  it('a fatal failure ends a live call; an ordinary one keeps it', () => {
    const thinking = run([
      { type: 'ring', ring: null }, { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: null },
      { type: 'heard', text: 'hej' },
    ]);
    expect(run([{ type: 'fail', message: 'gone', fatal: true }], thinking)).toMatchObject({ phase: 'ended', error: 'gone' });
    expect(run([{ type: 'fail', message: 'slow' }], thinking).phase).toBe('listening');
  });

  it('one ringing occurrence is its id and start time; the seen list is bounded', () => {
    expect(ringKey({ id: 'a', ts: 1 })).not.toBe(ringKey({ id: 'a', ts: 2 }));
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) rememberRing(seen, `k${i}`, 64);
    expect(seen.size).toBe(64);
    expect(seen.has('k199')).toBe(true);
    expect(seen.has('k0')).toBe(false);
  });
});

describe('Etap 2 progress and first-sentence streaming', () => {
  it('extractSpokenChunks waits for a confirmed sentence end while streaming and flushes on final', () => {
    expect(extractSpokenChunks('Przechodzi 41 z', false)).toEqual([]);
    expect(extractSpokenChunks('Sprawdzam plik app.', false)).toEqual([]);
    expect(extractSpokenChunks('Poprawiłem np. ', false)).toEqual([]);
    expect(extractSpokenChunks('1. Pierwszy', false)).toEqual([]);
    expect(extractSpokenChunks('Przechodzi 41 z 44. Nie przechodzą', false)).toEqual(['Przechodzi 41 z 44.']);
    expect(extractSpokenChunks('Przechodzi 41 z 44. Nie przechodzą dwa rabaty. Mam', false)).toEqual([
      'Przechodzi 41 z 44.',
      'Nie przechodzą dwa rabaty.',
    ]);
    expect(extractSpokenChunks('Gotowe. ```ts\nconst x = 1. ', false)).toEqual(['Gotowe.']);
    expect(extractSpokenChunks('Przechodzi 41 z 44. Mam poprawić?', true)).toEqual([
      'Przechodzi 41 z 44.',
      'Mam poprawić?',
    ]);
  });

  it('tracks capabilities, live activity, streaming reply in place, and barge-in during streaming', () => {
    const live = run([
      { type: 'ring', ring: null },
      { type: 'answer' },
      { type: 'connected', callId: 'c', greeting: null, can: ['progress'] },
    ]);
    expect(live.can).toEqual(['progress']);
    const thinking = run([{ type: 'heard', text: 'Sprawdź testy' }], live);
    const active = run([{ type: 'progress', activity: 'Czytam cart.ts', text: null }], thinking);
    expect(active).toMatchObject({ phase: 'thinking', activity: 'Czytam cart.ts' });
    expect(active.lines).toHaveLength(1);

    // First sentence arrives: switches to speaking and creates one streaming agent line.
    const speaking = run([{ type: 'progress', activity: null, text: 'Pierwsze zdanie. Drugie', speaking: true }], active);
    expect(speaking).toMatchObject({ phase: 'speaking', streaming: true, activity: null });
    expect(speaking.lines.map((l) => [l.who, l.text])).toEqual([['u', 'Sprawdź testy'], ['a', 'Pierwsze zdanie. Drugie']]);
    const streamId = speaking.lines[1].id;

    // More text updates the same line in place.
    const more = run([{ type: 'progress', text: 'Pierwsze zdanie. Drugie zdanie.', speaking: true }], speaking);
    expect(more.lines).toHaveLength(2);
    expect(more.lines[1]).toEqual({ id: streamId, who: 'a', text: 'Pierwsze zdanie. Drugie zdanie.' });

    // Barge-in during streaming stops speaking, and the final reply updates the text silently.
    const cut = run([{ type: 'barge_in' }], more);
    expect(cut).toMatchObject({ phase: 'listening', cut: true, streaming: false });
    const done = run([{ type: 'reply', text: 'Pierwsze zdanie. Drugie zdanie. Trzecie.' }], cut);
    expect(done).toMatchObject({ phase: 'listening', cut: true, streamLineId: null });
    expect(done.lines).toHaveLength(2);
    expect(done.lines[1].text).toBe('Pierwsze zdanie. Drugie zdanie. Trzecie.');
  });
});
