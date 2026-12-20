import { describe, expect, it } from 'vitest';
import {
  callNotificationId,
  callReducer,
  isFatalCallError,
  isNotAdmitted,
  isTurnTimeout,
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
