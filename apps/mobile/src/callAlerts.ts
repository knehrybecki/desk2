import { requireOptionalNativeModule } from 'expo';
import { Platform, Vibration } from 'react-native';
import type { CallSettingTarget, NativeCallReadiness } from './callReadiness';

export interface CallAlerts {
  startRing(): Promise<void>;
  stopRing(): Promise<void>;
  present?(id: string, title: string, body: string, channel: string): Promise<string>;
  dismiss?(id: string): Promise<void>;
  /** Android: inspects system notification, channel, full-screen, battery, DND, ringer, and OEM status. */
  readiness?(channelName: string): Promise<NativeCallReadiness>;
  /** Android: opens the exact system settings page for a missing call permission. Never bypasses DND. */
  openCallSetting?(target: CallSettingTarget, channelName: string): Promise<boolean>;
  /** Android: schedules a real delayed ring via AlarmManager so the user has time to lock the phone. */
  scheduleTestRing?(delaySeconds: number, title: string, body: string, channelName: string): Promise<boolean>;
  /** Android: cancels a pending delayed test ring and dismisses its notification. */
  cancelTestRing?(): Promise<void>;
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
/**
 * Android shows the call but plays nothing: Do Not Disturb, a silent phone or a muted channel.
 * With the app in front it plays the ringtone itself, so the channel does not matter there.
 */
export async function isRingSilenced(channelName: string, inFront: boolean): Promise<boolean> {
  const r = await loadCallAlerts()?.readiness?.(channelName).catch(() => null);
  if (!r?.available) return false;
  if (r.ringerMode === 'silent') return true;
  if (inFront) return !!r.dndOn;
  return (!!r.dndOn && !r.dndBypass) || r.notifications === false || !!r.callChannelSilent || r.callChannelImportance === 0;
}
/** Foreground only, bounded by the current authenticated ring; never opens the mic. */
export function startCallAlert(): () => void {
  const native = loadCallAlerts();
  let stopped = false;
  void native?.startRing().catch(() => {});
  Vibration.vibrate([0, 400, 200, 400, 2000], true);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    Vibration.cancel();
    void native?.stopRing().catch(() => {});
  };
  const timer = setTimeout(stop, 60_000);
  return () => { clearTimeout(timer); stop(); };
}
