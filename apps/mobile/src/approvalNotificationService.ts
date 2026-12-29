import * as Crypto from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  APPROVAL_ACTION_REJECT,
  APPROVAL_NOTIFICATION_CATEGORY,
  APPROVAL_NOTIFICATION_CHANNEL,
  APPROVAL_NOTIFICATION_ID_PREFIX,
  APPROVAL_NOTIFICATION_KIND,
  DESK_PUSH_KIND,
  generateApprovalNonce,
  getApprovalActionOptions,
  getApprovalNotificationId,
  resolveApprovalNotificationAction,
  type ApprovalNotificationDecision,
  type ApprovalNotificationPayload,
} from './approvalNotifications';

export interface ApprovalNotificationCategoryLabels {
  reject: string;
  channelName: string;
}

export interface ApprovalAuthPrompts {
  allowPrompt: string;
  rejectPrompt: string;
}

export interface ApprovalNotificationResponseMeta {
  responseDateMs: number;
  actionIdentifier: string;
  data: unknown;
  defaultActionIdentifier: string;
}

export interface SubscribeApprovalNotificationResponsesOptions {
  handledKeys: Set<string>;
  getPendingRequestIds: () => ReadonlySet<string>;
  getExpectedNonces: () => ReadonlyMap<string, string>;
  /** The computer on the screen. */
  here?: string | null;
  ttlSec: number;
  getNowSec?: () => number;
  onDecision: (
    decision: ApprovalNotificationDecision,
    meta: ApprovalNotificationResponseMeta
  ) => void;
}

/**
 * While the app is in front, the notifications it makes itself stay hidden: the same is on its screen.
 * What Desk sends through Apple is shown. It may be about any conversation, and it does not say which one.
 */
export function configureApprovalNotificationHandler(): void {
  if (Platform.OS === 'web') return;
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const show = (notification.request.content.data as { kind?: unknown } | null)?.kind === DESK_PUSH_KIND;
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}

/**
 * Registers the local notification category (and Android channel with PRIVATE
 * lock-screen visibility).
 * Only Reject is a notification action; approving happens in the app, on the full input.
 * On Android Reject opens the app and authenticates with expo-local-authentication; on iOS
 * it sets isAuthenticationRequired: true.
 */
export async function registerApprovalNotificationCategory(
  labels: ApprovalNotificationCategoryLabels
): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(APPROVAL_NOTIFICATION_CHANNEL, {
        name: labels.channelName,
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    }
    await Notifications.setNotificationCategoryAsync(APPROVAL_NOTIFICATION_CATEGORY, [
      {
        identifier: APPROVAL_ACTION_REJECT,
        buttonTitle: labels.reject,
        options: getApprovalActionOptions(APPROVAL_ACTION_REJECT, Platform.OS),
      },
    ]);
  } catch {
    // Ignore when native notification categories/channels are unavailable.
  }
}

export function generateApprovalNotificationNonce(): string | null {
  try {
    return generateApprovalNonce((bytes) => Crypto.getRandomValues(bytes));
  } catch {
    return null;
  }
}

/**
 * Requires device authentication (biometrics or PIN/passcode fallback) before
 * executing a notification approval/rejection action. Fails closed when no
 * screen lock is enrolled or authentication errors out.
 */
export async function authenticateForApprovalAction(
  allow: boolean,
  prompts: ApprovalAuthPrompts
): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const enrolledLevel = await LocalAuthentication.getEnrolledLevelAsync();
    if (enrolledLevel === LocalAuthentication.SecurityLevel.NONE) {
      return false;
    }
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: allow ? prompts.allowPrompt : prompts.rejectPrompt,
      disableDeviceFallback: false,
    });
    return result.success === true;
  } catch {
    return false;
  }
}

/** The address of this app at Apple. Null in an app signed without the push entitlement. */
export async function readApplePushToken(): Promise<string | null> {
  if (Platform.OS !== 'ios') return null;
  try {
    return String((await Notifications.getDevicePushTokenAsync()).data) || null;
  } catch {
    return null;
  }
}

/** Allowed already, may be asked for, or refused so that only the settings of the phone can change it. */
export async function notificationPermission(): Promise<'granted' | 'ask' | 'blocked'> {
  try {
    const now = await Notifications.getPermissionsAsync();
    const allowed = now.granted || now.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
    return allowed ? 'granted' : now.canAskAgain ? 'ask' : 'blocked';
  } catch {
    return 'blocked';
  }
}

/** Requests the permission to show notifications, both local ones and those from Apple. */
export async function requestApprovalNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const existing = await Notifications.getPermissionsAsync();
    if (
      existing.granted ||
      existing.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
    ) {
      return true;
    }
    const requested = await Notifications.requestPermissionsAsync({
      ios: {
        allowAlert: true,
        allowBadge: false,
        allowSound: true,
      },
    });
    return (
      requested.granted ||
      requested.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
    );
  } catch {
    return false;
  }
}

/** Informational only. No approval category, actions or agent output on the lock screen. */
/** `body` names no bot: it stands on a locked screen. */
export async function presentBotReplyNotification(id: string, body: string, title = 'Desk'): Promise<void> {
  if (Platform.OS === 'web') return;
  await Notifications.scheduleNotificationAsync({
    identifier: 'bot-' + id,
    content: { title, body, data: { kind: 'botReply' }, sound: 'default' },
    trigger: Platform.OS === 'android' ? { channelId: APPROVAL_NOTIFICATION_CHANNEL } : null,
  });
}

export async function presentApprovalNotification(
  payload: ApprovalNotificationPayload
): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: payload.notificationId,
      content: {
        title: payload.title,
        body: payload.body,
        data: payload.data,
        categoryIdentifier: payload.categoryIdentifier,
        sound: 'default',
      },
      trigger:
        Platform.OS === 'android'
          ? { channelId: APPROVAL_NOTIFICATION_CHANNEL }
          : null,
    });
  } catch {
    // Ignore scheduling errors (e.g. OS permission revoked after enabling).
  }
}

export async function dismissApprovalNotification(requestId: string): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await Notifications.dismissNotificationAsync(getApprovalNotificationId(requestId));
  } catch {
    // Ignore when the notification is already gone or module is unavailable.
  }
}

export async function dismissAllApprovalNotifications(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const presented = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      presented
        .filter((n) => {
          const data = n.request.content.data;
          return (
            (typeof data === 'object' &&
              data !== null &&
              'kind' in data &&
              data.kind === APPROVAL_NOTIFICATION_KIND) ||
            n.request.identifier.startsWith(APPROVAL_NOTIFICATION_ID_PREFIX)
          );
        })
        .map((n) =>
          Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
        )
    );
  } catch {
    // Ignore when presented notifications are unavailable.
  }
}

function getResponseKey(response: Notifications.NotificationResponse): string {
  return `${response.notification.date}:${response.notification.request.identifier}:${response.actionIdentifier}`;
}

export function subscribeToApprovalNotificationResponses(
  options: SubscribeApprovalNotificationResponsesOptions
): () => void {
  if (Platform.OS === 'web') return () => {};

  const {
    handledKeys,
    getPendingRequestIds,
    getExpectedNonces,
    here,
    ttlSec,
    getNowSec = () => Math.floor(Date.now() / 1000),
    onDecision,
  } = options;

  const handleResponse = (response: Notifications.NotificationResponse) => {
    const key = getResponseKey(response);
    if (handledKeys.has(key)) return;
    handledKeys.add(key);

    const responseDateMs = response.notification.date;
    const data = response.notification.request.content.data;
    const defaultActionIdentifier = Notifications.DEFAULT_ACTION_IDENTIFIER;
    const decision = resolveApprovalNotificationAction({
      actionIdentifier: response.actionIdentifier,
      data,
      defaultActionIdentifier,
      platform: Platform.OS,
      responseDateMs,
      nowSec: getNowSec(),
      ttlSec,
      pendingRequestIds: getPendingRequestIds(),
      expectedNonces: getExpectedNonces(),
      here,
    });
    if (decision.type !== 'ignore') {
      onDecision(decision, {
        responseDateMs,
        actionIdentifier: response.actionIdentifier,
        data,
        defaultActionIdentifier,
      });
    }
    return decision.type !== 'ignore';
  };

  try {
    const lastResponse = Notifications.getLastNotificationResponse();
    if (lastResponse && handleResponse(lastResponse)) {
      try {
        Notifications.clearLastNotificationResponse();
      } catch {
        // Ignore clear errors.
      }
    }
  } catch {
    // Ignore when getLastNotificationResponse is unavailable.
  }

  const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
  return () => {
    subscription.remove();
  };
}
