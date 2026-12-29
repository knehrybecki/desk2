import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
const app = vi.hoisted(() => ({ currentState: 'active', wake: () => {}, runs: new Set<(s: string) => void>(), addEventListener: (_: string, run: (s: string) => void) => { app.runs.add(run); app.wake = () => app.runs.forEach((r) => r('active')); return { remove: () => { app.runs.delete(run); } }; } }));
const phone = vi.hoisted(() => ({ os: 'ios', token: 'ab'.repeat(32) as string | null, saved: null as boolean | null }));
vi.mock('react-native', () => ({ AppState: app, Platform: { get OS() { return phone.os; } } }));
vi.mock('./approvalNotificationService', () => ({ readApplePushToken: async () => phone.token }));
vi.mock('./desk/memory', () => ({ loadNotices: async () => phone.saved }));
const server = vi.hoisted(() => ({ several: true, up: true, known: true, finished: 0, allowed: [] as string[], stopped: 0 }));
vi.mock('./pushServer', () => ({
  allowSending: async (token: string, host: string, hosts: string[]) => {
    server.allowed.push(`${token}@${host}`);
    return server.up || server.known ? { keyOf: (h: string) => (hosts.includes(h) ? (h === 'desk' ? 'k' : server.several ? `k-${h}` : undefined) : undefined), registered: Promise.resolve(server.up) } : null;
  },
  finishStopping: async () => { server.finished += 1; return server.up; },
  stopSending: async () => { server.stopped += 1; return server.up; },
}));
vi.mock('./irohTransport', () => ({ DeskRemoteError: class extends Error { constructor(readonly code: string) { super(code); } } }));
import { DeskRemoteError } from './irohTransport';
import type { DeskTransport } from './transport';
import { useApplePush } from './useApplePush';

let runtime: Runtime;
beforeEach(() => { vi.useFakeTimers(); Object.assign(server, { several: true, up: true, known: true, finished: 0, allowed: [], stopped: 0 }); Object.assign(phone, { os: 'ios', token: 'ab'.repeat(32), saved: null }); app.currentState = 'active'; });
afterEach(() => { runtime?.unmount(); vi.useRealTimers(); });
const mount = (pushToken = vi.fn(async (_token: string | null, _language: string, _key: string | null) => {})) => {
  const transport = { kind: 'iroh', pushHostId: 'desk', pushToken } as unknown as DeskTransport;
  runtime = createRuntime();
  return { pushToken, show: (enabled: boolean) => runtime.render(() => useApplePush(transport, enabled, 'pl')) };
};

it('gives Desk the address once notifications are on, and again at every return to the app', async () => {
  const { pushToken, show } = mount();
  show(false); await flush();
  expect(pushToken).not.toHaveBeenCalled();
  show(true); await flush();
  expect(show(true)).toBe(true);
  expect(pushToken.mock.calls).toEqual([[phone.token, 'pl', 'k']]);
  expect(server.allowed).toEqual([`${phone.token}@desk`]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(pushToken).toHaveBeenCalledTimes(1);
  app.wake(); await flush();
  expect(pushToken).toHaveBeenCalledTimes(2);
});

it('gives every computer its own key; a silent one holds nobody up and is asked again later', async () => {
  const [mac, pc] = [vi.fn(async () => {}), vi.fn(async () => {}).mockRejectedValueOnce(new DeskRemoteError('unreachable', ''))];
  const [shown, other] = [{ kind: 'iroh', pushHostId: 'desk', pushToken: mac }, { kind: 'iroh', pushHostId: 'pc', pushToken: pc }] as unknown as DeskTransport[];
  runtime = createRuntime();
  const others = [other!];
  const show = () => runtime.render(() => useApplePush(shown!, true, 'pl', others));
  show(); await flush();
  expect(show()).toBe(true);
  expect(mac.mock.calls).toEqual([[phone.token, 'pl', 'k']]);
  await vi.advanceTimersByTimeAsync(45000);
  expect(pc).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(15000); await flush();
  expect(pc.mock.calls.at(-1)).toEqual([phone.token, 'pl', 'k-pc']);
  expect(mac).toHaveBeenCalledTimes(1);
});

it('a computer that the server cannot serve does not get the address of the phone', async () => {
  server.several = false;
  const pc = vi.fn(async () => {});
  const [shown, other] = [{ kind: 'iroh', pushHostId: 'desk', pushToken: vi.fn(async () => {}) }, { kind: 'iroh', pushHostId: 'pc', pushToken: pc }] as unknown as DeskTransport[];
  runtime = createRuntime();
  const others = [other!];
  runtime.render(() => useApplePush(shown!, true, 'pl', others)); await flush();
  await vi.advanceTimersByTimeAsync(120000);
  expect(pc).not.toHaveBeenCalled();
});

it('takes the address back when notifications are switched off, also when that was in an earlier run', async () => {
  const first = mount();
  first.show(true); await flush(); first.show(false); await flush();
  expect(first.pushToken).toHaveBeenLastCalledWith(null, 'pl', null);
  expect(server.stopped).toBe(1);
  expect(first.show(false)).toBe(false);
  runtime.unmount();
  phone.saved = false;
  const second = mount();
  second.show(false); await flush();
  expect(second.pushToken.mock.calls).toEqual([[null, 'pl', null]]);
});

it('tries again when the computer does not answer, but not with an older Desk', async () => {
  const flaky = mount(vi.fn().mockRejectedValueOnce(new DeskRemoteError('unreachable', '')).mockResolvedValue(undefined));
  flaky.show(true); await flush();
  expect(flaky.show(true)).toBe(false);
  await vi.advanceTimersByTimeAsync(15000); await flush();
  expect(flaky.show(true)).toBe(true);
  runtime.unmount();
  const old = mount(vi.fn().mockRejectedValue(new DeskRemoteError('bad_request', '')));
  old.show(true); await flush(); await vi.advanceTimersByTimeAsync(60000);
  expect(old.pushToken).toHaveBeenCalledTimes(1);
});

it('does not hold Desk up when the notification server is down, and registers later', async () => {
  server.up = false;
  const { pushToken, show } = mount();
  show(true); await flush();
  expect(show(true)).toBe(true);
  expect(pushToken).toHaveBeenCalledTimes(1);
  server.up = true;
  await vi.advanceTimersByTimeAsync(15000); await flush();
  expect(server.allowed).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(60000);
  expect(server.allowed).toHaveLength(2);
});

it('keeps the address from Desk until the server has the phone for the first time', async () => {
  Object.assign(server, { up: false, known: false });
  const { pushToken, show } = mount();
  show(true); await flush();
  expect(pushToken).not.toHaveBeenCalled();
  server.up = true;
  await vi.advanceTimersByTimeAsync(15000); await flush();
  expect(pushToken).toHaveBeenCalledTimes(1);
});

it('goes on ending an old right without any computer until the server hears it', async () => {
  server.up = false;
  runtime = createRuntime();
  const none = { kind: 'iroh' } as unknown as DeskTransport;
  runtime.render(() => useApplePush(none, true, 'pl')); await flush();
  await vi.advanceTimersByTimeAsync(15000);
  expect(server.finished).toBe(2);
  server.up = true;
  await vi.advanceTimersByTimeAsync(60000);
  expect(server.finished).toBe(3);
});

it('does nothing while the switch is not known, and tells Desk nothing of "off" before it is', async () => {
  phone.saved = false;
  const { pushToken, show } = mount();
  runtime.render(() => useApplePush({ kind: 'iroh', pushHostId: 'desk', pushToken } as unknown as DeskTransport, null, 'pl')); await flush();
  await vi.advanceTimersByTimeAsync(60000);
  expect(pushToken).not.toHaveBeenCalled();
  expect(server.allowed).toEqual([]);
  expect(server.stopped).toBe(0);
  show(true); await flush();
  expect(pushToken).toHaveBeenCalledTimes(1);
});

it('waits for the address from Apple instead of giving up, and stays quiet on Android', async () => {
  phone.token = null;
  const free = mount();
  free.show(true); await flush();
  expect(free.pushToken).not.toHaveBeenCalled();
  phone.token = 'ab'.repeat(32);
  await vi.advanceTimersByTimeAsync(15000); await flush();
  expect(free.pushToken).toHaveBeenCalledTimes(1);
  expect(free.show(true)).toBe(true);
  runtime.unmount();
  phone.token = null;
  const none = mount();
  none.show(true); await flush(); await vi.advanceTimersByTimeAsync(60000);
  expect(none.pushToken).not.toHaveBeenCalled();
  expect(none.show(true)).toBe(false);
  runtime.unmount();
  Object.assign(phone, { os: 'android', token: 'x' });
  const android = mount();
  android.show(true); await flush();
  expect(android.pushToken).not.toHaveBeenCalled();
});
