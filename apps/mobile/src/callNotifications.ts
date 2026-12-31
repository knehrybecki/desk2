import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { CALL_NOTIFICATION_KIND, callNotificationId, ringIdFromNotificationData } from './callLogic';

import { loadCallAlerts } from './callAlerts';

const CALL_CHANNEL = 'agent-calls';
export const CALL_NOTIFICATION_CATEGORY = 'incoming_call';
export const CALL_ACTION_ANSWER = 'call_answer';
export const CALL_ACTION_DECLINE = 'call_decline';

export type CallNotificationAction =
  | { action: 'answer' | 'decline' | 'open'; ringId: string };

/** Registers Answer / Decline action buttons for iOS incoming-call notifications. */
export async function registerIncomingCallNotificationCategory(labels: {
  answer: string;
  decline: string;
}): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    await Notifications.setNotificationCategoryAsync(CALL_NOTIFICATION_CATEGORY, [
      {
        identifier: CALL_ACTION_ANSWER,
        buttonTitle: labels.answer,
        options: { opensAppToForeground: true },
      },
      {
        identifier: CALL_ACTION_DECLINE,
        buttonTitle: labels.decline,
        options: { opensAppToForeground: false, isDestructive: true },
      },
    ]);
  } catch {
    // Ignore when notification categories are unavailable.
  }
}

/** Subscribes to Answer / Decline / tap responses on incoming-call notifications (deduplicated). */
export function subscribeToCallNotificationResponses(
  onAction: (event: CallNotificationAction) => void,
): () => void {
  if (Platform.OS === 'web') return () => {};
  const handledKeys = new Set<string>();
  const handle = (response: Notifications.NotificationResponse): boolean => {
    const data = response.notification?.request?.content?.data;
    const ringId = ringIdFromNotificationData(data);
    if (!ringId) return false;
    const key = `${response.notification.date}:${response.notification.request.identifier}:${response.actionIdentifier}`;
    if (handledKeys.has(key)) return true;
    handledKeys.add(key);
    const id = response.actionIdentifier;
    if (id === CALL_ACTION_ANSWER) {
      onAction({ action: 'answer', ringId });
    } else if (id === CALL_ACTION_DECLINE) {
      onAction({ action: 'decline', ringId });
    } else if (id === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      onAction({ action: 'open', ringId });
    }
    return true;
  };
  try {
    const last = Notifications.getLastNotificationResponse?.();
    if (last && handle(last)) {
      try { Notifications.clearLastNotificationResponse?.(); } catch {}
    }
  } catch {
    // Ignore when unavailable.
  }
  if (typeof Notifications.addNotificationResponseReceivedListener !== 'function') return () => {};
  const sub = Notifications.addNotificationResponseReceivedListener((res) => { handle(res); });
  return () => sub.remove();
}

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
        ...(Platform.OS === 'ios' ? { categoryIdentifier: CALL_NOTIFICATION_CATEGORY } : {}),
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

/** `ringId`: `<computer>/<ring>`; only `<computer>/` is all of its rings. A ring of another computer stays. */
export async function dismissIncomingCallNotification(ringId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  const computer = ringId.slice(0, ringId.indexOf('/') + 1);
  const native = loadCallAlerts();
  try {
    await native?.dismiss?.(ringId);
  } catch {
    // Already gone.
  }
  try {
    await native?.endNativeCall?.(ringId === computer ? '' : ringId);
  } catch {
    // Already gone.
  }
  try {
    if (ringId) {
      await Notifications.dismissNotificationAsync(callNotificationId(ringId));
    }
    if (typeof Notifications.getPresentedNotificationsAsync === 'function') {
      const presented = await Notifications.getPresentedNotificationsAsync();
      await Promise.all(
        presented
          .filter((n) => ringIdFromNotificationData(n.request.content.data)?.startsWith(computer))
          .map((n) => Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})),
      );
    }
  } catch {
    // Already gone.
  }
}
