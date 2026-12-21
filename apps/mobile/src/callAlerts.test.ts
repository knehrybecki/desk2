import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const alert=vi.hoisted(()=>({startRing:vi.fn(async()=>{}),stopRing:vi.fn(async()=>{}),vibrate:vi.fn(),cancel:vi.fn()}));
vi.mock('expo',()=>({requireOptionalNativeModule:()=>alert}));
vi.mock('react-native',()=>({Platform:{OS:'ios'},Vibration:{vibrate:alert.vibrate,cancel:alert.cancel}}));
import {startCallAlert} from './callAlerts';
beforeEach(()=>{vi.clearAllMocks();vi.useFakeTimers();});
afterEach(()=>vi.useRealTimers());
it('foreground ring uses no microphone and stops after the ring or sixty seconds',async()=>{
 const stop=startCallAlert();
 expect(alert.startRing).toHaveBeenCalledOnce();expect(alert.vibrate).toHaveBeenCalledOnce();
 stop();stop();expect(alert.stopRing).toHaveBeenCalledOnce();expect(alert.cancel).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(60_000);expect(alert.stopRing).toHaveBeenCalledOnce();
 startCallAlert();await vi.advanceTimersByTimeAsync(60_000);expect(alert.stopRing).toHaveBeenCalledTimes(2);
});
