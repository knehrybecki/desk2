import { describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ os: 'android', now: 'active', effects: [] as (() => void | (() => void))[], change: null as null | ((s: string) => void) }));
vi.mock('react', () => ({ useEffect: (run: () => void) => env.effects.push(run) }));
vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; } },
  AppState: { get currentState() { return env.now; }, addEventListener: (_: string, f: (s: string) => void) => { env.change = (s) => { env.now = s; f(s); }; return { remove: () => { env.change = null; } }; } },
}));
import { IrohTransport, type IrohNative } from './irohTransport';
import { useBackgroundNotices } from './useBackgroundNotices';

const host = { node: 'home', relay: null, addrs: ['10.0.0.1:1'] };
function run(on: boolean | null, paired = true) {
  const native = { startKeepAlive: vi.fn(async () => true), clearNotices: vi.fn(async () => {}), setOpenChat: vi.fn() };
  env.effects = [];
  useBackgroundNotices(new IrohTransport(native as unknown as IrohNative, 'key', paired ? host : null), on, 'en', 'app-1');
  const [leave, stop] = env.effects.map((effect) => effect());
  return { ...native, leave, stop };
}

describe('useBackgroundNotices', () => {
  it('gives the service the computer and the switch, also at every return to the app', () => {
    const { startKeepAlive, clearNotices, stop } = run(true);
    expect(startKeepAlive).toHaveBeenCalledWith('key', 'home', null, ['10.0.0.1:1'], true, true);
    env.change!('background');
    expect(startKeepAlive).toHaveBeenCalledTimes(1);
    env.change!('active');
    expect(startKeepAlive).toHaveBeenCalledTimes(2);
    expect(clearNotices).toHaveBeenCalledTimes(2);
    stop!();
    expect(env.change).toBeNull();
  });
  it('a change behind another app reaches the service, and the notices stay', () => {
    env.now = 'background';
    const { startKeepAlive, clearNotices } = run(true);
    expect(startKeepAlive).toHaveBeenCalledTimes(1);
    expect(clearNotices).not.toHaveBeenCalled();
    env.change!('active');
    expect(clearNotices).toHaveBeenCalledTimes(1);
  });
  it('names the conversation on the screen, and forgets it when the screen changes', () => {
    const { setOpenChat, leave } = run(true);
    expect(setOpenChat.mock.calls).toEqual([['app-1']]);
    leave!();
    expect(setOpenChat).toHaveBeenLastCalledWith(null);
  });
  it('tells the service that notifications are off, and nothing before the switch is known', () => {
    expect(run(false).startKeepAlive).toHaveBeenCalledWith('key', 'home', null, ['10.0.0.1:1'], false, true);
    expect(run(null).startKeepAlive).not.toHaveBeenCalled();
    expect(run(true, false).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'ios';
    expect(run(true).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'android';
  });
});
