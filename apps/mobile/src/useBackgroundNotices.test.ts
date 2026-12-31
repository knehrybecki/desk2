import { describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => {
  const listeners = new Set<(s: string) => void>();
  return {
    os: 'android', now: 'active', effects: [] as (() => void | (() => void))[], deps: [] as unknown[][], listeners,
    change(s: string) { env.now = s; for (const f of [...listeners]) f(s); },
  };
});
vi.mock('react', () => ({ useRef: (current: unknown) => ({ current }), useEffect: (run: () => void, deps: unknown[]) => { env.effects.push(run); env.deps.push(deps); } }));
vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; } },
  AppState: { get currentState() { return env.now; }, addEventListener: (_: string, f: (s: string) => void) => { env.listeners.add(f); return { remove: () => { env.listeners.delete(f); } }; } },
}));
import { IrohTransport, type IrohNative } from './irohTransport';
import { useBackgroundNotices } from './useBackgroundNotices';

const host = { node: 'home', relay: null, addrs: ['10.0.0.1:1'] };
function run(on: boolean | null, paired = true) {
  const native = { startKeepAlive: vi.fn(async () => true), clearNotices: vi.fn(async () => {}), setOpenChat: vi.fn() };
  env.effects = [];
  env.listeners.clear();
  useBackgroundNotices(new IrohTransport(native as unknown as IrohNative, 'key', paired ? host : null), on, 'en', 'app-1');
  const [leave, stop] = env.effects.map((effect) => effect());
  return { ...native, leave, stop };
}

describe('useBackgroundNotices', () => {
  it('gives the service the computer and the switch, also at every return to the app', () => {
    const { startKeepAlive, clearNotices, leave, stop } = run(true);
    expect(startKeepAlive).toHaveBeenCalledWith('key', JSON.stringify([{ ...host, name: '' }]), true, true);
    env.change!('background');
    expect(startKeepAlive).toHaveBeenCalledTimes(1);
    env.change!('active');
    expect(startKeepAlive).toHaveBeenCalledTimes(2);
    expect(clearNotices).toHaveBeenCalledTimes(2);
    leave!();
    stop!();
    expect(env.listeners.size).toBe(0);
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
    expect(setOpenChat.mock.calls).toEqual([['home', 'app-1']]);
    leave!();
    expect(setOpenChat).toHaveBeenLastCalledWith(null, null);
  });
  // Android calls the app visible for some 5 s after it has left the screen. A notice of that time was confirmed and never shown.
  it('no conversation is on the screen from the moment the app leaves it', () => {
    const { setOpenChat } = run(true);
    env.change!('background');
    expect(setOpenChat).toHaveBeenLastCalledWith(null, null);
    env.change!('active');
    expect(setOpenChat).toHaveBeenLastCalledWith('home', 'app-1');
    env.now = 'background';
    expect(run(true).setOpenChat.mock.calls).toEqual([[null, null]]);
    env.now = 'active';
  });
  // The service itself refuses until then, so the switch it hears about stays as the user set it.
  it('calls the service again once a stop from its notification is over', () => {
    const native = { startKeepAlive: vi.fn(async () => true), clearNotices: vi.fn(async () => {}), setOpenChat: vi.fn() };
    const transport = new IrohTransport(native as unknown as IrohNative, 'key', host);
    env.deps = [];
    useBackgroundNotices(transport, true, 'en', null, true);
    useBackgroundNotices(transport, true, 'en', null, false);
    expect(env.deps[1]).not.toEqual(env.deps[3]);
    expect(env.deps[0]).toEqual(env.deps[2]);
  });
  it('tells the service that notifications are off, and nothing before the switch is known', () => {
    expect(run(false).startKeepAlive).toHaveBeenCalledWith('key', JSON.stringify([{ ...host, name: '' }]), false, true);
    expect(run(null).startKeepAlive).not.toHaveBeenCalled();
    expect(run(true, false).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'ios';
    expect(run(true).startKeepAlive).not.toHaveBeenCalled();
    env.os = 'android';
  });
});
