import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRuntime, flush, type Runtime } from './testing/hookRuntime';
vi.mock('react', async()=> (await import('./testing/hookRuntime')).reactMock);
const app=vi.hoisted(()=>({currentState:'active',addEventListener:()=>({remove:()=>{}})}));
const mem=vi.hoisted(()=>new Map<string,string>());
vi.mock('react-native',()=>({AppState:app}));
vi.mock('expo-secure-store',()=>({
 WHEN_UNLOCKED_THIS_DEVICE_ONLY:1,
 getItemAsync:async(k:string)=>mem.get(k)??null,
 setItemAsync:async(k:string,v:string)=>{mem.set(k,v);},
}));
import { useNtfy } from './useNtfy';
import { genericMessage } from './ntfy';
import type { DeskTransport } from './transport';
let runtime:Runtime;
beforeEach(()=>{vi.useFakeTimers();mem.clear();app.currentState='active';});
afterEach(()=>{runtime?.unmount();vi.useRealTimers();vi.unstubAllGlobals();});
it('does not contact relay before opt-in and only polls in foreground',async()=>{
 const subscription={server:'https://notify.example.test',topic:'desk-'+'a'.repeat(64),mode:'ntfy'};
 const client={kind:'iroh',pushHostId:'desktop-a',pushSubscription:vi.fn(async()=>subscription)} as unknown as DeskTransport;
 const fetcher=vi.fn(async()=>new Response(JSON.stringify({event:'message',topic:subscription.topic,id:'notice',time:100,message:genericMessage('approval')})));
 vi.stubGlobal('fetch',fetcher);
 runtime=createRuntime();const render=()=>runtime.render(()=>useNtfy(client));
 render();await flush();render();await flush();
 expect(client.pushSubscription).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 await render().toggle();render();await flush();let view=render();
 expect(view.items).toEqual([{id:'notice',kind:'approval',time:100}]);
 app.currentState='background';await vi.advanceTimersByTimeAsync(30000);render();expect(fetcher).toHaveBeenCalledTimes(1);
 app.currentState='active';await vi.advanceTimersByTimeAsync(15000);view=render();expect(view.items).toHaveLength(1);
 await view.toggle();render();await vi.advanceTimersByTimeAsync(30000);expect(fetcher).toHaveBeenCalledTimes(2);
});
it('loses the topic and messages when desktop revokes opt-in, without falling back to a public topic',async()=>{
 const subscription={server:'https://notify.example.test',topic:'desk-'+'b'.repeat(64),mode:'ntfy'};
 const rpc=vi.fn(async()=>subscription as typeof subscription|null);
 const client={kind:'iroh',pushHostId:'desktop-b',pushSubscription:rpc} as unknown as DeskTransport;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response('')));
 runtime=createRuntime();const render=()=>runtime.render(()=>useNtfy(client));
 render();await flush();await render().toggle();render();await flush();expect(render().subscription).toEqual(subscription);
 rpc.mockResolvedValue(null);await vi.advanceTimersByTimeAsync(15000);
 expect(render().subscription).toBeNull();expect(render().items).toEqual([]);
 expect(render().status).toBe('NTFY_NOT_ENABLED');
});

it('does not reuse mobile consent from the previous desktop during the render before its settings load',async()=>{
 const config={server:'https://notify.example.test',topic:'desk-'+'a'.repeat(64),mode:'ntfy'};
 const a={kind:'iroh',pushHostId:'desktop-a',pushSubscription:vi.fn(async()=>config)} as unknown as DeskTransport;
 const b={kind:'iroh',pushHostId:'desktop-b',pushSubscription:vi.fn(async()=>config)} as unknown as DeskTransport;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response('')));
 runtime=createRuntime();let transport=a;const render=()=>runtime.render(()=>useNtfy(transport));
 render();await flush();await render().toggle();render();await flush();render();
 transport=b;render();await flush();render();await flush();
 expect(b.pushSubscription).not.toHaveBeenCalled();expect(render().enabled).toBe(false);
});
