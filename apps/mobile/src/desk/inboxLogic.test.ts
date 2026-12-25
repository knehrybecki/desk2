import type { Notice, PhoneInbox } from '@desk2/protocol';
import { describe, expect, it } from 'vitest';
import { afterAct, answersOf, bellOf, KINDS, muteActs, nameOf, newsIn, newsOf, noConversation, partsOf } from './inboxLogic';
import { inboxWords } from './inboxWords';

const pl = inboxWords('pl');
const notice = (more: Partial<Notice> = {}): Notice => ({
  id: '1', chat: 'a', kind: 'approval', name: 'Koszyk', project: '/p', agent: 'claude', child: false, at: 10, text: 'Zapis', command: 'rm a', answers: [], request: 'r1', via: 'chat',
  cut: false, fresh: true, done: null, part: 'waiting', card: true, muted: false, ...more,
});
const inbox = (rows: Notice[], more: Partial<PhoneInbox> = {}): PhoneInbox => ({ locked: false, rows, dots: [], muted: [], off: [], ...more });

describe('the list of the computer on the phone', () => {
  it('puts first what one tap settles, and counts what waits before what is new', () => {
    const rows = [
      notice({ id: 'm', kind: 'mockup', at: 1 }), notice({ id: 'q', kind: 'question', at: 2 }), notice({ id: 'a2', at: 9 }), notice({ id: 'a1', at: 3 }),
      notice({ id: 'd', kind: 'finished', part: 'finished' }), notice({ id: 'e', kind: 'finished', part: 'earlier' }),
    ];
    const parts = partsOf(inbox(rows));
    expect(parts.waiting.map((n) => n.id)).toEqual(['a1', 'a2', 'q', 'm']);
    expect([parts.finished.map((n) => n.id), parts.earlier.map((n) => n.id)]).toEqual([['d'], ['e']]);
    expect(bellOf(inbox(rows))).toEqual({ n: 4, all: 5, waits: true });
    expect(bellOf(inbox([rows[4]]))).toEqual({ n: 1, all: 1, waits: false });
    expect(bellOf(inbox([rows[5]]))).toEqual({ n: 0, all: 0, waits: false });
  });

  it('allows only a request that is shown whole, on a phone with the right to answer', () => {
    expect(answersOf(notice(), true)).toEqual({ allow: true, deny: true, ready: [], cut: false });
    expect(answersOf(notice({ cut: true }), true)).toMatchObject({ allow: false, deny: true, cut: true });
    expect(answersOf(notice({ command: 'x\n'.repeat(7) }), true)).toMatchObject({ allow: false, cut: true });
    expect(answersOf(notice({ command: `ls${'\u00a0'.repeat(12)}; rm x` }), true)).toMatchObject({ allow: false, cut: true });
    expect(answersOf(notice({ kind: 'question', answers: ['a'], cut: true }), true).ready).toEqual([]);
    for (const n of [notice({ via: 'terminal' }), notice({ request: '' }), notice({ part: 'earlier' }), notice({ kind: 'mockup' })]) expect(answersOf(n, true)).toMatchObject({ allow: false, deny: false, ready: [] });
    expect(answersOf(notice(), false)).toMatchObject({ allow: false, deny: false });
    expect(answersOf(notice({ kind: 'question', answers: ['a', 'b', 'c', 'd', 'e'] }), true)).toMatchObject({ allow: false, deny: false, ready: ['a', 'b', 'c', 'd'] });
  });

  it('knows what an open conversation settles', () => {
    expect(newsOf(null, 'a')).toBeNull();
    expect(newsOf(inbox([notice({ fresh: false })]), 'a'), 'a question stays until it is answered').toBeNull();
    expect(newsOf(inbox([notice({ id: 'd', kind: 'finished', part: 'finished' })]), 'a')).toBe('d');
    expect(newsOf(inbox([notice({ id: 'f', kind: 'failed', fresh: false })]), 'a')).toBe('f');
    expect(newsOf(inbox([], { dots: ['a'] }), 'a')).toBe('');
    expect(newsOf(inbox([notice({ chat: 'b' })]), 'a')).toBeNull();
  });

  it('knows what has no conversation to open', () => {
    expect(['update:2.0.1', 'flow:/p\nnight\nr1', 'disk:d1', 'guardian:'].every(noConversation)).toBe(true);
    expect(['shop', 'talk:1', 'bot:1', 'mockup:1', 'workflow-notes'].some(noConversation)).toBe(false);
  });
  it('mutes one conversation and leaves a muted project alone', () => {
    const news = newsIn(inbox([], { muted: ['a', '/p', 'old'], dots: ['b'] }), pl);
    expect([news.muted('a'), news.muted('c', '/p'), news.muted('bot:old'), news.muted('c', '/q'), news.has('b'), news.has('a')]).toEqual([true, true, true, false, true, false]);
    expect(muteActs(['/p'], 'c')).toEqual({ on: true, acts: [{ act: 'mute', chat: 'c', on: true }] });
    expect(muteActs(['bot:x', 'x'], 'bot:x')).toEqual({ on: false, acts: [{ act: 'mute', chat: 'bot:x', on: false }, { act: 'mute', chat: 'x', on: false }] });
  });

  it('shows a changed setting before the window has written it down', () => {
    expect(afterAct(inbox([]), { act: 'mute', chat: 'a', on: true }).muted).toEqual(['a']);
    expect(afterAct(inbox([], { muted: ['a', 'b'] }), { act: 'mute', chat: 'a', on: false }).muted).toEqual(['b']);
    expect(afterAct(inbox([]), { act: 'phone', what: 'short', on: false }).off).toEqual(['short']);
    expect(afterAct(inbox([], { off: ['short'] }), { act: 'phone', what: 'short', on: true }).off).toEqual([]);
  });

  it('names every kind in both languages, and a conversation without a name', () => {
    for (const words of [pl, inboxWords('en')]) expect(KINDS.every((kind) => words.kinds[kind])).toBe(true);
    expect(KINDS).toHaveLength(8);
    expect([nameOf(notice(), pl), nameOf(notice({ name: '' }), pl), nameOf(notice({ name: '', agent: '', chat: 'bot:x' }), pl), nameOf(notice({ name: '', agent: '', chat: 'talk:x' }), pl)]).toEqual(['Koszyk', 'Claude', 'Bot', 'Rozmowa']);
  });
});
