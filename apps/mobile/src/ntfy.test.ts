import { describe, expect, it, vi } from 'vitest';
import { readNotices, topicUrl, safeSubscription, genericMessage } from './ntfy';

const subscription = { server: 'https://notify.example.test', topic: 'desk-' + 'a'.repeat(64), mode: 'ntfy' as const };
function event(id: string, extra = {}) { return { id, event: 'message', time: 100, topic: subscription.topic, title: 'Desk', message: genericMessage('finished'), ...extra }; }
describe('paired ntfy delivery', () => {
  it('accepts only HTTPS and a private generated topic, not credentials or redirects', () => {
    expect(safeSubscription(subscription)).toEqual(subscription);
    for (const server of ['http://notify.example.test', 'https://u:pass@notify.example.test', 'https://notify.example.test/?secret=1']) expect(safeSubscription({...subscription, server})).toBeNull();
    expect(safeSubscription({...subscription, topic:'public'})).toBeNull();
    expect(topicUrl(subscription)).toBe('https://notify.example.test/' + subscription.topic);
  });
  it('reads notices without publisher credentials and never accepts arbitrary payload or actions', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response([event('a'), event('b',{message:'secret /private/file'}), event('c',{topic:'other'})].map(v=>JSON.stringify(v)).join('\n')));
    const result = await readNotices(subscription, null, [], new AbortController().signal, fetcher);
    expect(result.items.map(v=>v.id)).toEqual(['a']);
    expect(result.cursor).toBe('c');
    expect(fetcher.mock.calls[0]?.[0]).toContain('/json?poll=1&since=1h');
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({credentials:'omit',redirect:'error'});
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain('Authorization');
    expect(JSON.stringify(result.items)).not.toMatch(/secret|actions|private/);
  });
  it('deduplicates replayed batches and does not store remote title/click', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response([event('a'), event('b',{title:'private', click:'https://evil.example',actions:[{action:'http'}]})].map(v=>JSON.stringify(v)).join('\n')));
    const result=await readNotices(subscription,'a',['a'],new AbortController().signal,fetcher);
    expect(result.items).toEqual([{id:'b',kind:'finished',time:100}]);
  });
  it('fails with only a code, and rejects oversized batches', async () => {
    await expect(readNotices(subscription,null,[],new AbortController().signal,async()=>new Response('private response',{status:403}))).rejects.toThrow('HTTP_403');
    await expect(readNotices(subscription,null,[],new AbortController().signal,async()=>new Response('x'.repeat(300000)))).rejects.toThrow('NTFY_SIZE');
  });
});
