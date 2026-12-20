import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async () => (await import('./testing/hookRuntime')).reactMock);
import { useSessionOutput } from './useSessionOutput';
import type { DeskTransport } from './transport';
let rt: Runtime;
beforeEach(() => { vi.useFakeTimers(); rt = createRuntime(); });
afterEach(() => { rt.unmount(); vi.useRealTimers(); });
describe('live output', () => {
  it('loads the selected session and refreshes it without fabricated agent text', async () => {
    let output = 'real output';
    const readLines = vi.fn(async () => output);
    const transport = { readLines } as unknown as DeskTransport;
    const render = () => rt.render(() => useSessionOutput(transport, 'real', true));
    render(); await flush();
    expect(render().text).toBe('real output');
    output = 'new output';
    await vi.advanceTimersByTimeAsync(5000);
    expect(render().text).toBe('new output');
    expect(readLines).toHaveBeenLastCalledWith('real', 200);
  });
  it('never shows late output from the previous session and pauses in background', async () => {
    let finish!: (s: string) => void;
    const readLines = vi.fn((slug: string) => slug === 'first' ? new Promise<string>(r => { finish = r; }) : Promise.resolve('second'));
    const transport = { readLines } as unknown as DeskTransport;
    const render = (slug: string, active = true) => rt.render(() => useSessionOutput(transport, slug, active));
    render('first'); await flush();
    expect(render('second').text).toBe('');
    await flush(); finish('old first'); await flush();
    expect(render('second').text).toBe('second');
    render('second', false);
    const count = readLines.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(readLines).toHaveBeenCalledTimes(count);
  });
  it('shows a real refusal and retries on refresh, without overlapping reads', async () => {
    const readLines = vi.fn().mockRejectedValueOnce(new Error('Brak dostępu')).mockResolvedValue('allowed');
    const transport = { readLines } as unknown as DeskTransport;
    const render = () => rt.render(() => useSessionOutput(transport, 'real', true));
    render(); await flush();
    expect(render().error).toBe('Brak dostępu');
    render().refresh(); render(); await flush();
    expect(render().text).toBe('allowed');
  });
});
