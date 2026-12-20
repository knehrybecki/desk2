import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { CALL_NOTIFICATION_KIND, callNotificationId } from './callLogic';

const CALL_CHANNEL = 'agent-calls';

/** A local notification for a call the desktop is ringing while the app is not in the foreground. */
export async function presentIncomingCallNotification(ring: {
  id: string;
  title: string;
  body: string;
  channelName: string;
}): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CALL_CHANNEL, {
        name: ring.channelName,
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    }
    await Notifications.scheduleNotificationAsync({
      identifier: callNotificationId(ring.id),
      content: {
        title: ring.title,
        body: ring.body,
        data: { kind: CALL_NOTIFICATION_KIND, ringId: ring.id },
        sound: 'default',
      },
      trigger: Platform.OS === 'android' ? { channelId: CALL_CHANNEL } : null,
    });
  } catch {
    // Permission revoked or notifications unavailable: the ring still shows in the app.
  }
}

export async function dismissIncomingCallNotification(ringId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.dismissNotificationAsync(callNotificationId(ringId));
  } catch {
    // Already gone.
  }
}
