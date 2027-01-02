import type { PhoneBot, PhoneComputer, PhoneInbox } from '@desk2/protocol';
import { describe, expect, it, vi } from 'vitest';
import { gathered, nightOf, planOf, sayEvening } from './eveningPlan';
import type { SessionRow, Wait } from './logic';
import { words } from './words';

const w = words('en');
const hour = 3600;
const now = Math.floor(Date.now() / 1000);
const night = { since: now - hour, until: now + 9 * hour, hour: 7 };
const computer = (more: object = {}, power = true) => ({ name: 'Mac', rights: { power }, evening: { night: null, lid: false, lidAsks: false }, ...more }) as unknown as PhoneComputer;
const silent = (power = true) => computer({ evening: { night, lid: false, lidAsks: false } }, power);

describe('the silence as the phone knows it', () => {
  it('goes on until its hour, also when the computer was not asked since', () => {
    expect(nightOf(silent(), now * 1000)).toEqual(night);
    expect(nightOf(silent(), night.until * 1000)).toBeNull();
    expect(nightOf(computer(), now * 1000)).toBeNull();
    expect(nightOf(computer({ evening: undefined }), now * 1000)).toBeNull();
    expect(nightOf(null, now * 1000)).toBeNull();
  });

  it('lists what works, what stands and the bots that work', () => {
    const row = (slug: string, group: string) => ({ title: slug, group, session: { slug, agent: 'claude', project: { name: 'flower-shop' } } }) as unknown as SessionRow;
    const wait = (slug: string, kind: string) => ({ id: `w-${slug}`, slug, title: slug, kind }) as unknown as Wait;
    const bot = (id: string, state: string) => ({ id, name: id, state }) as unknown as PhoneBot;
    const plan = planOf([row('a', 'working'), row('b', 'waiting'), row('c', 'ready')], [wait('b', 'approval'), wait('gone', 'question')], [bot('x', 'working'), bot('y', 'idle'), bot('z', 'waiting')], w);
    expect(plan.map((r) => [r.title, r.note, r.state])).toEqual([
      ['a', 'flower-shop', 'works'], ['b', 'flower-shop', 'approval'], ['gone', '', 'answer'], ['x', 'bot', 'works'],
    ]);
  });

  it('counts what gathered, and gives no number that it may not read', () => {
    const n = (part: string, kind: string) => ({ id: `${part}${kind}`, part, kind, at: 1 });
    const inbox = (more: object) => ({ locked: false, rows: [n('waiting', 'approval'), n('waiting', 'question'), n('waiting', 'failed'), n('finished', 'finished'), n('earlier', 'finished')], ...more }) as unknown as PhoneInbox;
    expect(gathered(inbox({}))).toEqual({ finished: 1, decide: 2, stopped: 1 });
    expect(gathered(inbox({ locked: true }))).toBeNull();
    expect(gathered(null)).toBeNull();
  });
});

describe('"Done for today" and "I\'m back" in a conversation', () => {
  function desk(state: PhoneComputer | Error, works: number | Error = 3) {
    const act = vi.fn(async (_: object): Promise<unknown> => ({}));
    const say = (text: string, locale = 'en') => sayEvening(text, {
      w: words(locale), act, explain: (e) => `! ${(e as Error).message}`,
      computer: async () => { if (state instanceof Error) throw state; return state; },
      works: async () => { if (works instanceof Error) throw works; return works; },
    });
    return { act, say };
  }

  it('starts the silence until the usual hour or the one that was said', async () => {
    const { act, say } = desk(computer());
    expect(await say('Done for today')).toBe('Silence until 7:00, 3 sessions are working.');
    expect(await say('Kończę na dziś, do ósmej', 'pl')).toBe('Cisza do 8:00, 3 sesje pracują.');
    expect(act.mock.calls.map(([a]) => a)).toEqual([{ act: 'start', hour: 7 }, { act: 'start', hour: 8 }]);
  });

  it('refuses an hour outside the morning, and switches nothing on', async () => {
    const { act, say } = desk(computer());
    expect(await say('Kończę na dziś, do jedenastej', 'pl')).toBe('Cisza może trwać do pełnej godziny od 5:00 do 9:00.');
    expect(act).not.toHaveBeenCalled();
  });

  it('supports timed away voice orders (1 h and 2–4 h) and refuses invalid durations', async () => {
    const { act, say } = desk(computer());
    expect(await say('Wychodzę na godzinę', 'pl')).toMatch(/^Cisza do \d+:\d\d, 3 sesje pracują\.$/);
    expect(act).toHaveBeenLastCalledWith({ act: 'start', mode: 'hour', durationMin: 60 });
    expect(await say('Out for 3 hours', 'en')).toMatch(/^Silence until \d+:\d\d, 3 sessions are working\.$/);
    expect(act).toHaveBeenLastCalledWith({ act: 'start', mode: 'hours', durationMin: 180 });
    expect(await say('Wychodzę na 6 godzin', 'pl')).toBe('Wyjście czasowe może trwać 1, 2, 3 albo 4 godziny.');
    expect(act).toHaveBeenCalledTimes(2);
  });

  it('said again, keeps the hour that was chosen', async () => {
    const { act, say } = desk(computer({ evening: { night: { ...night, hour: 9 }, lid: false, lidAsks: false } }), 1);
    expect(await say('Done for today')).toBe('Silence until 9:00, 1 session is working.');
    expect(act).not.toHaveBeenCalled();
  });

  it('"I\'m back" is an order only during the silence', async () => {
    const ended = desk(silent());
    expect(await ended.say("I'm back")).toBe('The silence is over.');
    expect(ended.act).toHaveBeenCalledWith({ act: 'end' });
    const plain = desk(computer());
    expect(await plain.say('Wracam', 'pl')).toBeNull();
    expect(plain.act).not.toHaveBeenCalled();
  });

  it('leaves every other sentence, an older Desk and a silent computer to the agent', async () => {
    expect(desk(computer()).say('Run the tests')).toBeNull();
    expect(await desk(computer({ evening: undefined })).say('Done for today')).toBeNull();
    expect(await desk(new Error('gone')).say('Done for today')).toBeNull();
  });

  it('says that this phone may not, and what went wrong', async () => {
    const weak = desk(computer({}, false));
    expect(await weak.say('Done for today')).toBe(w.noRight);
    expect(weak.act).not.toHaveBeenCalled();
    const broken = desk(computer());
    broken.act.mockRejectedValue(new Error('locked'));
    expect(await broken.say('Done for today')).toBe('! locked');
    expect(await desk(computer(), new Error('x')).say('Done for today')).toBe('Silence until 7:00.');
  });
});
