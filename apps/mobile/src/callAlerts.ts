import { requireOptionalNativeModule } from 'expo';
import { Platform, Vibration } from 'react-native';

export interface CallAlerts {
  startRing(): Promise<void>;
  stopRing(): Promise<void>;
  present?(id: string, title: string, body: string, channel: string): Promise<string>;
  dismiss?(id: string): Promise<void>;
  /** iOS only: registers PushKit VoIP push token for native CallKit incoming calls. */
  registerVoipPush?(): Promise<string | null>;
  /** iOS only: presents a native CallKit incoming call screen. */
  reportIncomingCall?(id: string, title: string, body: string): Promise<string>;
  /** iOS only: dismisses an active native CallKit call. */
  endNativeCall?(id: string): Promise<void>;
}
/** Optional in Expo Go; native release builds autolink modules/desk-calls. */
export function loadCallAlerts(): CallAlerts | null {
  if (Platform.OS === 'web') return null;
  try { return requireOptionalNativeModule<CallAlerts>('DeskCalls'); } catch { return null; }
}
/** Foreground only, bounded by the current authenticated ring; never opens the mic. */
export function startCallAlert(): () => void {
  const native=loadCallAlerts();
  let stopped=false;
  void native?.startRing().catch(()=>{});
  Vibration.vibrate([0, 400, 200, 400, 2000], true);
  const stop=()=>{
    if(stopped)return;
    stopped=true;
    Vibration.cancel();
    void native?.stopRing().catch(()=>{});
  };
  const timer=setTimeout(stop,60_000);
  return ()=>{clearTimeout(timer);stop();};
}
