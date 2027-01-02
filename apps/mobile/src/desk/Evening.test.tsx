import type { PhoneComputer } from '@desk2/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush, mount } from '../testing/hookRuntime';

const env = vi.hoisted(() => ({ names: (...all: string[]) => Object.fromEntries(all.map((n) => [n, n])) }));
vi.mock('react', async () => (await import('../testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({ View: 'View', StyleSheet: { create: (s: unknown) => s }, useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }) }));
vi.mock('./BotFace', () => env.names('BotFace'));
vi.mock('./ui', () => ({
  C: {}, ICON: {}, TOUCH: 48, NARROW: 400, Press: 'Pressable', Alive: 'Alive', STRONG: {}, MEDIUM: {}, themed: (make: () => unknown) => make(), T: 'Text', ...env.names('Button', 'Card', 'Group', 'Icon', 'Mark', 'Row', 'Segment', 'SwitchRow'),
  // The footer is a property: without this it would not be drawn.
  Sheet: ({ footer, children }: any) => [children, footer],
}));

import { EveningCard, EveningSheet } from './Evening';
import type { PlanRow } from './eveningPlan';
import { words } from './words';

const w = words('en');
let shown: ReturnType<typeof mount>;
afterEach(() => shown?.unmount());
const button = (label: string) => shown.all('Button').find((b) => b.props.label === label)?.props;
const working: PlanRow = { key: 'a', title: 'Cart', note: 'flower-shop', state: 'works', agent: 'claude' };
const waiting: PlanRow = { key: 'b', title: 'Rain', note: 'weather-app', state: 'approval', agent: 'codex' };

function sheet(computer: object = {}, props: object = {}) {
  const on = { onStart: vi.fn(async (_hour: number, _lid?: boolean) => ''), onClose: vi.fn() };
  const mac = { battery: { percent: 64, charging: false }, evening: { night: null, lid: false, lidAsks: false }, ...computer } as unknown as PhoneComputer;
  shown = mount(() => <EveningSheet w={w} computer={mac} night={null} plan={[working, waiting]} {...on} {...props} />);
  return on;
}
const start = async () => { button('Done for today').onPress(); await flush(); };
const lid = () => shown.all('SwitchRow')[0]?.props;

describe('the sheet of "Done for today"', () => {
  it('offers the hours from 5 to 9 with 7 chosen, and starts with the one that was picked', async () => {
    const on = sheet();
    const hours = () => shown.all('Segment')[0].props;
    expect(hours().items.map((i: any) => i.label)).toEqual(['5:00', '6:00', '7:00', '8:00', '9:00']);
    expect(hours().value).toBe('7');
    hours().onPick('8');
    expect(hours().value).toBe('8');
    await start();
    expect(on.onStart).toHaveBeenCalledWith(8, undefined);
    expect(on.onClose).toHaveBeenCalledOnce();
  });

  it('shows what works and what waits, and says that it stays so', () => {
    sheet();
    expect(shown.texts()).toEqual(expect.arrayContaining(['Cart', 'flower-shop', 'working', 'Rain', 'waits for approval', 'Without an answer 1 session waits until the morning.']));
    shown.unmount();
    sheet({}, { plan: [] });
    expect(shown.texts()).toContain('Nothing is going on. No agent is working now.');
  });

  it('on battery warns about the end of the work, and sends the lid only when it was changed', async () => {
    const on = sheet();
    expect(shown.texts()).toContain('The Mac runs on battery: 64%');
    expect(lid()).toMatchObject({ on: false, disabled: false, note: w.evening.lidOff });
    lid().onChange();
    expect(lid()).toMatchObject({ on: true, note: w.evening.lidOn });
    await start();
    expect(on.onStart).toHaveBeenCalledWith(7, true);
  });

  it('does not warn on the charger, without a battery, or when nothing works', () => {
    for (const [computer, plan] of [[{ battery: { percent: 64, charging: true } }, [working]], [{ battery: null }, [working]], [{}, [waiting]]] as const) {
      sheet(computer, { plan });
      expect(lid()).toBeUndefined();
      shown.unmount();
    }
  });

  it('cannot switch the lid on when the Mac would ask for a password', () => {
    sheet({ evening: { night: null, lid: false, lidAsks: true } });
    expect(lid()).toMatchObject({ on: false, disabled: true, note: w.evening.lidAsks });
  });

  it('stays open with the reason when the computer refuses', async () => {
    const on = sheet();
    on.onStart.mockResolvedValue('Unlock Desk on the computer.');
    await start();
    expect(on.onClose).not.toHaveBeenCalled();
    expect(shown.texts()).toContain('Unlock Desk on the computer.');
    expect(button('Done for today').disabled).toBe(false);
  });

  it('changes the hour of a silence that goes on', () => {
    sheet({}, { night: { since: 1, until: 2, hour: 9 } });
    expect(shown.all('Segment')[0].props.value).toBe('9');
  });

  it('supports switching to 1 h or 2–4 h away modes in the same sheet', async () => {
    const on = sheet();
    const modeSeg = () => shown.all('Segment').find((s) => s.props.name === w.evening.awayPick)!.props;
    modeSeg().onPick('hour');
    expect(button(w.evening.goHour)).toBeDefined();
    button(w.evening.goHour).onPress();
    await flush();
    expect(on.onStart).toHaveBeenCalledWith(7, undefined, { mode: 'hour', durationMin: 60 });
  });
});

describe('the silence on the first screen', () => {
  const card = (props: object) => { shown = mount(() => <EveningCard w={w} busy={false} gathered={{ finished: 2, decide: 1, stopped: 0 }} {...props} />); };

  it('counts what gathered, ends and changes the hour', () => {
    const on = { onBack: vi.fn(), onHour: vi.fn() };
    card(on);
    expect(shown.texts()).toEqual(expect.arrayContaining(['Collected for the morning: 2 finished tasks', 'To decide: 1.']));
    button("I'm back").onPress();
    button('Change the hour').onPress();
    expect([on.onBack.mock.calls.length, on.onHour.mock.calls.length]).toEqual([1, 1]);
  });

  it('has no buttons without the right, and no numbers that it may not read', () => {
    card({ gathered: null });
    expect(shown.all('Button')).toEqual([]);
    expect(shown.texts()).toEqual(['Results and new questions gather on the computer.']);
  });
});
