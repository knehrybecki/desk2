import { describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ os: 'android', effects: [] as (() => void | (() => void))[], change: null as null | ((s: string) => void) }));
vi.mock('react', () => ({ useEffect: (run: () => void) => env.effects.push(run) }));
vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; } },
  AppState: { currentState: 'active', addEventListener: (_: string, f: (s: string) => void) => { env.change = f; return { remove: () => { env.change = null; } }; } },
}));
import { IrohTransport, type IrohNative } from './irohTransport';
import { useBackgroundNotices } from './useBackgroundNotices';

const host = { node: 'home', relay: null, addrs: ['10.0.0.1:1'] };
function run(on: boolean | null, paired = true) {
  const native = { startKeepAlive: vi.fn(async () => true), clearNotices: vi.fn(async () => {}) };
  env.effects = [];
  useBackgroundNotices(new IrohTransport(native as unknown as IrohNative, 'key', paired ? host : null), on, 'en');
  const stop = env.effects[0]!();
  return { ...native, stop };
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
  it('tells the service that notifications are off, and nothing before the switch is known', () => {
    expect(run(false).startKeepAlive).toHaveBeenCalledWith('key', 'home', null, ['10.0.0.1:1'], false, true);
    expect(run(null).startKeepAlive).not.toHaveBeenCalled();
    expect(run(true, false).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'ios';
    expect(run(true).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'android';
  });
});
