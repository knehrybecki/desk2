import { beforeEach, describe, expect, it, vi } from 'vitest';
const env = vi.hoisted(() => ({ os: 'android', native: {} as any, unavailable: false }));
vi.mock('react-native', () => ({ Platform: { get OS() { return env.os; } } }));
vi.mock('expo', () => ({ requireNativeModule: (name: string) => {
  expect(name).toBe('DeskIroh');
  if (env.unavailable) throw new Error('module missing');
  return env.native;
} }));
import { loadDeskIroh } from '../modules/desk-iroh/src';
import { IrohTransport } from './irohTransport';
beforeEach(() => {
  env.os = 'android'; env.unavailable = false;
  env.native = { generateSecretKey: () => 'a'.repeat(64), publicId: async () => 'self',
    connect: vi.fn(async () => 1), close: vi.fn(async () => {}),
    request: vi.fn(async (_handle: number, raw: string) => {
      const request = JSON.parse(raw);
      if (request.type === 'pair') return JSON.stringify({ type: 'paired' });
      if (request.type === 'sendText') return JSON.stringify({ type: 'sent' });
      return JSON.stringify({ type: 'sessions', sessions: [] });
    }) };
});
describe('native mobile transport', () => {
  it.each(['android', 'ios'])('loads the real module on %s', (os) => {
    env.os = os; expect(loadDeskIroh()).toBe(env.native);
  });
  it('does not pretend a browser or a missing module is connected', () => {
    env.os = 'web'; expect(loadDeskIroh()).toBeNull();
    env.os = 'android'; env.unavailable = true; expect(loadDeskIroh()).toBeNull();
  });
  it('Android pairs with a one-use code before sending chat through desk/1', async () => {
    const native = loadDeskIroh(); expect(native).not.toBeNull();
    const transport = new IrohTransport(native!, 'a'.repeat(64), null);
    await expect(transport.sendText('fixture', 'Cześć 👋')).rejects.toMatchObject({code: 'not_paired'});
    expect(env.native.connect).not.toHaveBeenCalled();
    const url = 'desk://pair/' + Buffer.from(JSON.stringify({v:1,node:'fixture-node',token:'one-use'})).toString('base64url');
    expect((await transport.pair(url, 'Android')).paired).toBe(true);
    await transport.sendText('fixture', 'Cześć 👋');
    expect(env.native.request.mock.calls.map((call: any[]) => JSON.parse(call[1]))).toEqual([
      {type:'pair',token:'one-use',name:'Android'},
      {type:'sendText',slug:'fixture',text:'Cześć 👋'},
    ]);
  });
});
