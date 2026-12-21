import {beforeEach, expect, it, vi} from 'vitest';
const mocks=vi.hoisted(()=>({os:'ios', schedule:vi.fn(), channel:vi.fn(), dismiss:vi.fn(), native:vi.fn(), stop:vi.fn()}));
vi.mock('react-native',()=>({Platform:{get OS(){return mocks.os;}}}));
vi.mock('expo',()=>({requireOptionalNativeModule:()=>null}));
vi.mock('expo-notifications',()=>({
 scheduleNotificationAsync:mocks.schedule,setNotificationChannelAsync:mocks.channel,dismissNotificationAsync:mocks.dismiss,
 AndroidImportance:{HIGH:4},AndroidNotificationVisibility:{PRIVATE:0},AndroidAudioUsage:{NOTIFICATION_RINGTONE:6},
}));
import {presentIncomingCallNotification} from './callNotifications';
beforeEach(()=>{vi.clearAllMocks();mocks.os='ios';});
it('iPhone ring is time-sensitive but never critical and contains no conversation data',async()=>{
 await presentIncomingCallNotification({id:'r',title:'Desk',body:'Agent czeka.',channelName:'Połączenia'});
 expect(mocks.schedule.mock.calls[0][0].content).toMatchObject({interruptionLevel:'timeSensitive',sound:'default',data:{kind:'incoming-call',ringId:'r'}});
 expect(mocks.schedule.mock.calls[0][0].content).not.toHaveProperty('critical');
});
it('Android fallback uses a private high priority ringtone channel with vibration',async()=>{
 mocks.os='android';
 await presentIncomingCallNotification({id:'r',title:'Desk',body:'Agent czeka.',channelName:'Połączenia'});
 expect(mocks.channel.mock.calls[0][1]).toMatchObject({importance:4,lockscreenVisibility:0,sound:'default',enableVibrate:true});
});
