import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type Runtime } from './testing/hookRuntime';

const env = vi.hoisted(() => ({ os: 'android', listeners: new Map<string, Set<(s: string) => void>>() }));
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
vi.mock('react-native', () => ({
  Platform: { get OS() { return env.os; } },
  AppState: { addEventListener: (kind: string, f: (s: string) => void) => {
    const set = env.listeners.get(kind) ?? new Set();
    env.listeners.set(kind, set.add(f));
    return { remove: () => { set.delete(f); } };
  } },
}));
import { IrohTransport, type IrohNative } from './irohTransport';
import { useStoppedNotices } from './useStoppedNotices';

let rt: Runtime;
beforeEach(() => { rt = createRuntime(); env.os = 'android'; env.listeners.clear(); });
afterEach(() => rt.unmount());

function phone(native: Partial<IrohNative>) {
  const transport = new IrohTransport(native as IrohNative, 'key', null);
  const view = () => rt.render(() => useStoppedNotices(transport));
  view();
  return { view, say: (kind: string, s = '') => { for (const f of env.listeners.get(kind) ?? []) f(s); } };
}

describe('useStoppedNotices', () => {
  it('knows about a stop from before the app was opened', () => {
    expect(phone({ noticesStopped: () => true }).view().stopped).toBe(true);
  });
  it('reads it again when the panel of notifications closes over the open app, and at a return', () => {
    let stopped = false;
    const { view, say } = phone({ noticesStopped: () => stopped });
    expect(view().stopped).toBe(false);
    stopped = true;
    say('focus');
    expect(view().stopped).toBe(true);
    stopped = false;
    say('change', 'background');
    expect(view().stopped).toBe(true);
    say('change', 'active');
    expect(view().stopped).toBe(false);
  });
  it('is over once the user decided in the app', () => {
    const clearStop = vi.fn();
    const { view } = phone({ noticesStopped: () => true, clearStop });
    view().clear();
    expect(clearStop).toHaveBeenCalledTimes(1);
    expect(view().stopped).toBe(false);
  });
  it('asks nothing on an iPhone, and an older build has no stop', () => {
    expect(phone({}).view().stopped).toBe(false);
    rt.unmount();
    rt = createRuntime();
    env.os = 'ios';
    const noticesStopped = vi.fn(() => true);
    expect(phone({ noticesStopped }).view().stopped).toBe(false);
    expect(noticesStopped).not.toHaveBeenCalled();
  });
});
