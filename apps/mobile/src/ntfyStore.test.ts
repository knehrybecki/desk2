import { beforeEach, expect, it, vi } from 'vitest';
const memory=vi.hoisted(()=>new Map<string,string>());
vi.mock('expo-secure-store',()=>({
 WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
 getItemAsync:async(key:string)=>memory.get(key)??null,
 setItemAsync:async(key:string,value:string)=>{memory.set(key,value);},
}));
import { emptyNtfy,loadNtfy,saveNtfy,saveNtfyEnabled } from './ntfyStore';
beforeEach(()=>memory.clear());
it('keeps preferences per paired host and does not undo opt-out with a late poll',async()=>{
 await saveNtfyEnabled('host-a',true);
 await saveNtfy('host-a',{...emptyNtfy(),enabled:true,topic:'secret',cursor:'last'});
 await saveNtfyEnabled('host-a',false);
 await saveNtfy('host-a',{...emptyNtfy(),enabled:true,topic:'secret',cursor:'late'});
 expect((await loadNtfy('host-a')).enabled).toBe(false);
 expect((await loadNtfy('host-a')).cursor).toBe('late');
 expect(await loadNtfy('host-b')).toEqual(emptyNtfy());
});
