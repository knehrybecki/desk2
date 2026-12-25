import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { CALL_NOTIFICATION_KIND, callNotificationId } from './callLogic';

import { loadCallAlerts } from './callAlerts';

const CALL_CHANNEL = 'agent-calls';

/** A local notification for a call the desktop is ringing while the app is not in the foreground. */
export async function presentIncomingCallNotification(ring: {
  id: string;
  title: string;
  body: string;
  channelName: string;
}): Promise<'full-screen' | 'notification' | 'unavailable'> {
  if (Platform.OS === 'web') return 'unavailable';
  try {
    if (Platform.OS === 'android') {
      const native = loadCallAlerts();
      if (native?.present) {
        const result = await native.present(ring.id, ring.title, ring.body, ring.channelName);
        if (result === 'full-screen' || result === 'notification') return result;
      }
      await Notifications.setNotificationChannelAsync(CALL_CHANNEL, {
        name: ring.channelName,
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
        sound: 'default',
        enableVibrate: true,
        vibrationPattern: [0, 400, 200, 400],
        audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE },
      });
    }
    await Notifications.scheduleNotificationAsync({
      identifier: callNotificationId(ring.id),
      content: {
        title: ring.title,
        body: ring.body,
        data: { kind: CALL_NOTIFICATION_KIND, ringId: ring.id },
        sound: 'default',
        interruptionLevel: 'timeSensitive',
      },
      trigger: Platform.OS === 'android' ? { channelId: CALL_CHANNEL } : null,
    });
    return 'notification';
  } catch {
    // Permission revoked or notifications unavailable: the ring still shows in the app.
    return 'unavailable';
  }
}

export async function dismissIncomingCallNotification(ringId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await loadCallAlerts()?.dismiss?.(ringId);
    await Notifications.dismissNotificationAsync(callNotificationId(ringId));
  } catch {
    // Already gone.
  }
}
