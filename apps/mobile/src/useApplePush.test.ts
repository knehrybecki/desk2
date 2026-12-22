import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
const app = vi.hoisted(() => ({ currentState: 'active', wake: () => {}, addEventListener: (_: string, run: (s: string) => void) => { app.wake = () => run('active'); return { remove: () => {} }; } }));
const phone = vi.hoisted(() => ({ os: 'ios', token: 'ab'.repeat(32) as string | null, saved: null as boolean | null }));
vi.mock('react-native', () => ({ AppState: app, Platform: { get OS() { return phone.os; } } }));
vi.mock('./approvalNotificationService', () => ({ readApplePushToken: async () => phone.token }));
vi.mock('./desk/memory', () => ({ loadNotices: async () => phone.saved }));
vi.mock('./irohTransport', () => ({ DeskRemoteError: class extends Error { constructor(readonly code: string) { super(code); } } }));
import { DeskRemoteError } from './irohTransport';
import type { DeskTransport } from './transport';
import { useApplePush } from './useApplePush';

let runtime: Runtime;
beforeEach(() => { vi.useFakeTimers(); Object.assign(phone, { os: 'ios', token: 'ab'.repeat(32), saved: null }); app.currentState = 'active'; });
afterEach(() => { runtime?.unmount(); vi.useRealTimers(); });
const mount = (pushToken = vi.fn(async (_token: string | null, _language: string) => {})) => {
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
  expect(pushToken.mock.calls).toEqual([[phone.token, 'pl']]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(pushToken).toHaveBeenCalledTimes(1);
  app.wake(); await flush();
  expect(pushToken).toHaveBeenCalledTimes(2);
});

it('takes the address back when notifications are switched off, also when that was in an earlier run', async () => {
  const first = mount();
  first.show(true); await flush(); first.show(false); await flush();
  expect(first.pushToken).toHaveBeenLastCalledWith(null, 'pl');
  expect(first.show(false)).toBe(false);
  runtime.unmount();
  phone.saved = false;
  const second = mount();
  second.show(false); await flush();
  expect(second.pushToken.mock.calls).toEqual([[null, 'pl']]);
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

it('stays quiet on Android and in an app signed without notifications', async () => {
  phone.token = null;
  const free = mount();
  free.show(true); await flush(); await vi.advanceTimersByTimeAsync(60000);
  expect(free.pushToken).not.toHaveBeenCalled();
  expect(free.show(true)).toBe(false);
  runtime.unmount();
  Object.assign(phone, { os: 'android', token: 'x' });
  const android = mount();
  android.show(true); await flush();
  expect(android.pushToken).not.toHaveBeenCalled();
});
