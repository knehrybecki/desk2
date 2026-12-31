import type { RemotePermissionRequest } from '@desk2/protocol';

export const APPROVAL_NOTIFICATION_CATEGORY = 'approval_request';
export const APPROVAL_NOTIFICATION_CHANNEL = 'approval_requests';
export const APPROVAL_NOTIFICATION_ID_PREFIX = 'desk_approval_';
/**
 * Legacy identifier: older builds registered an "Allow" button. It is no longer offered, and a
 * response carrying it (a notification already on the lock screen) only opens the app.
 */
export const APPROVAL_ACTION_ALLOW = 'allow';
export const APPROVAL_ACTION_REJECT = 'reject';
export const APPROVAL_NOTIFICATION_KIND = 'permission_request';
/** A notification that Desk sent through Apple (`apns.rs`). It is generic, so a tap only opens the list. */
export const DESK_PUSH_KIND = 'desk_push';
export const APPROVAL_NOTIFICATION_TTL_SEC = 180;
/** A tap or "Reject" on a notification: as long as Desk waits. Only a request that still waits is answered. */
export const APPROVAL_RESPONSE_TTL_SEC = 1800;
export const APPROVAL_NOTIFICATION_REDACTED_BODY = 'Agent prosi o zgodę';

export interface ApprovalNotificationState {
  notifiedIds: ReadonlySet<string>;
  presentedIds: ReadonlySet<string>;
  noncesById: ReadonlyMap<string, string>;
}

export type ApprovalNotificationData = {
  kind: typeof APPROVAL_NOTIFICATION_KIND;
  requestId: string;
  nonce: string;
  /** The computer that asked; missing from an older app. */
  pc?: string;
};

export interface ApprovalNotificationPayload {
  id: string;
  notificationId: string;
  title: string;
  body: string;
  data: ApprovalNotificationData;
  categoryIdentifier: typeof APPROVAL_NOTIFICATION_CATEGORY;
}

export interface ApprovalNotificationPlan {
  notify: ApprovalNotificationPayload[];
  /** Permission request IDs whose presented local notifications should be dismissed. */
  dismiss: string[];
  nextState: ApprovalNotificationState;
}

export interface ReconcileApprovalNotificationsInput {
  requests: ReadonlyArray<RemotePermissionRequest>;
  state: ApprovalNotificationState;
  appState: string | null | undefined;
  enabled: boolean;
  redactedBody?: string;
  /** The computer that asks. Its name is the title when the phone has several. */
  pc?: { node: string; name: string };
  nowSec?: number;
  ttlSec?: number;
  generateNonce?: () => string | null;
}

export interface ApprovalNotificationActionOptions {
  opensAppToForeground: boolean;
  isAuthenticationRequired: boolean;
  isDestructive?: boolean;
}

export type ApprovalNotificationDecision =
  | {
      type: 'answer';
      requestId: string;
      allow: boolean;
      nonce: string;
      requiresAuth: boolean;
    }
  /** `from`, `what`: the tag and the kind of a notification that came through the server. */
  | { type: 'open'; requestId?: string; reason: 'tap' | 'expired'; from?: string; what?: string }
  /** It belongs to another computer than the one on the screen: nothing is answered here. */
  | { type: 'elsewhere'; pc: string }
  | {
      type: 'ignore';
      reason:
        | 'invalid'
        | 'expired'
        | 'not_pending'
        | 'nonce_mismatch'
        | 'unknown_action';
    };

export interface ResolveApprovalNotificationActionInput {
  actionIdentifier: string;
  data: unknown;
  defaultActionIdentifier: string;
  platform?: string;
  responseDateMs?: number;
  nowSec?: number;
  ttlSec?: number;
  pendingRequestIds: ReadonlySet<string>;
  expectedNonces: ReadonlyMap<string, string>;
  /** The computer that `pendingRequestIds` and `expectedNonces` belong to. */
  here?: string | null;
}

export function createEmptyApprovalNotificationState(): ApprovalNotificationState {
  return {
    notifiedIds: new Set<string>(),
    presentedIds: new Set<string>(),
    noncesById: new Map<string, string>(),
  };
}

export function getApprovalNotificationId(requestId: string): string {
  return `${APPROVAL_NOTIFICATION_ID_PREFIX}${requestId}`;
}

export function generateApprovalNonce(
  fillRandomBytes?: (bytes: Uint8Array) => Uint8Array
): string | null {
  const bytes = new Uint8Array(16);
  if (fillRandomBytes) {
    fillRandomBytes(bytes);
  } else if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    return null;
  }

  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Action options registered with the OS notification category (Reject only: what is approved
 * must be seen in full in the app, never from the lock screen).
 * On Android, `isAuthenticationRequired` is ignored by expo-notifications,
 * so the action opens the app and authenticates via expo-local-authentication.
 */
export function getApprovalActionOptions(
  actionIdentifier: string,
  platform: string
): ApprovalNotificationActionOptions {
  const opensAppToForeground = platform === 'android';
  if (actionIdentifier === APPROVAL_ACTION_REJECT) {
    return {
      opensAppToForeground,
      isAuthenticationRequired: true,
      isDestructive: true,
    };
  }
  return {
    opensAppToForeground,
    isAuthenticationRequired: true,
  };
}

/**
 * Android ignores isAuthenticationRequired, so the action opens the app and the
 * app asks for device authentication before answering. On iOS the system
 * already requires the device to be unlocked before it delivers the action
 * (isAuthenticationRequired, background action), and an app in the background
 * cannot show Face ID, so no second in-app check there. Unknown platforms fail
 * closed.
 */
export function requiresLocalAuthForApprovalAction(
  actionIdentifier: string,
  platform?: string
): boolean {
  return actionIdentifier === APPROVAL_ACTION_REJECT && platform !== 'ios';
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isAppInBackground(appState: string | null | undefined): boolean {
  return appState === 'background';
}

export function isPermissionRequestExpired(
  request: RemotePermissionRequest,
  nowSec?: number,
  ttlSec?: number
): boolean {
  if (nowSec === undefined || ttlSec === undefined) return false;
  if (request.expiresAt) return nowSec >= request.expiresAt;
  if (!Number.isFinite(request.ts)) return true;
  return nowSec - request.ts >= ttlSec;
}

export function isNotificationResponseExpired(
  responseDateMs: number | undefined,
  nowSec?: number,
  ttlSec?: number
): boolean {
  if (nowSec === undefined || ttlSec === undefined) return false;
  if (typeof responseDateMs !== 'number' || !Number.isFinite(responseDateMs)) {
    return true;
  }
  return nowSec - responseDateMs / 1000 >= ttlSec;
}

/**
 * Pure reconciliation step deciding which local approval notifications to show
 * and which to dismiss.
 *
 * - Never notifies while the app is in the foreground (only when `appState === 'background'`).
 * - Never notifies when `enabled` is false, and dismisses any presented approval notifications.
 * - Deduplicates by request id forever in `notifiedIds`.
 * - Dismisses any previously presented notification whose request is no longer active
 *   (answered or expired), or when notifications are disabled, and revokes its nonce.
 * - Names neither the agent, the project nor the request: a notification stands on a locked screen.
 * - Fails closed and skips scheduling if no random nonce can be generated.
 */
export function reconcileApprovalNotifications(
  input: ReconcileApprovalNotificationsInput
): ApprovalNotificationPlan {
  const {
    requests,
    state,
    appState,
    enabled,
    redactedBody = APPROVAL_NOTIFICATION_REDACTED_BODY,
    nowSec,
    ttlSec,
    generateNonce,
    pc,
  } = input;

  const uniqueActive: RemotePermissionRequest[] = [];
  const activeIds = new Set<string>();

  for (const request of requests) {
    if (activeIds.has(request.id)) continue;
    if (isPermissionRequestExpired(request, nowSec, ttlSec)) continue;
    activeIds.add(request.id);
    uniqueActive.push(request);
  }

  const nextNotifiedIds = new Set(state.notifiedIds);
  const nextPresentedIds = new Set(state.presentedIds);
  const nextNoncesById = new Map(state.noncesById);
  const dismiss: string[] = [];

  for (const id of state.presentedIds) {
    if (!enabled || !activeIds.has(id)) {
      dismiss.push(id);
      nextPresentedIds.delete(id);
      nextNoncesById.delete(id);
    }
  }

  const notify: ApprovalNotificationPayload[] = [];
  if (enabled && isAppInBackground(appState)) {
    const createNonce = generateNonce ?? (() => generateApprovalNonce());
    for (const request of uniqueActive) {
      if (nextNotifiedIds.has(request.id)) continue;
      const nonce = createNonce();
      if (!nonce) continue;
      notify.push({
        id: request.id,
        notificationId: getApprovalNotificationId(request.id),
        title: pc?.name || 'Desk',
        body: redactedBody.trim() || APPROVAL_NOTIFICATION_REDACTED_BODY,
        data: {
          kind: APPROVAL_NOTIFICATION_KIND,
          requestId: request.id,
          nonce,
          ...(pc && { pc: pc.node }),
        },
        categoryIdentifier: APPROVAL_NOTIFICATION_CATEGORY,
      });
      nextNotifiedIds.add(request.id);
      nextPresentedIds.add(request.id);
      nextNoncesById.set(request.id, nonce);
    }
  }

  return {
    notify,
    dismiss,
    nextState: {
      notifiedIds: nextNotifiedIds,
      presentedIds: nextPresentedIds,
      noncesById: nextNoncesById,
    },
  };
}

export function markApprovalNotificationDismissed(
  state: ApprovalNotificationState,
  requestId: string
): ApprovalNotificationState {
  const hadPresented = state.presentedIds.has(requestId);
  const hadNonce = state.noncesById.has(requestId);
  if (!hadPresented && !hadNonce) return state;

  let nextPresentedIds: ReadonlySet<string> = state.presentedIds;
  if (hadPresented) {
    const copy = new Set(state.presentedIds);
    copy.delete(requestId);
    nextPresentedIds = copy;
  }

  let nextNoncesById: ReadonlyMap<string, string> = state.noncesById;
  if (hadNonce) {
    const copy = new Map(state.noncesById);
    copy.delete(requestId);
    nextNoncesById = copy;
  }

  return {
    notifiedIds: state.notifiedIds,
    presentedIds: nextPresentedIds,
    noncesById: nextNoncesById,
  };
}

export function resolveApprovalNotificationAction(
  input: ResolveApprovalNotificationActionInput
): ApprovalNotificationDecision {
  const {
    actionIdentifier,
    data,
    defaultActionIdentifier,
    platform,
    responseDateMs,
    nowSec,
    ttlSec,
    pendingRequestIds,
    expectedNonces,
    here,
  } = input;

  if (typeof data === 'object' && data !== null && 'kind' in data && data.kind === DESK_PUSH_KIND) {
    return actionIdentifier === defaultActionIdentifier
      ? {
          type: 'open', reason: 'tap',
          ...('from' in data && typeof data.from === 'string' && { from: data.from }),
          ...('what' in data && typeof data.what === 'string' && { what: data.what }),
        }
      : { type: 'ignore', reason: 'unknown_action' };
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    !('kind' in data) ||
    !('requestId' in data)
  ) {
    return { type: 'ignore', reason: 'invalid' };
  }
  if (
    data.kind !== APPROVAL_NOTIFICATION_KIND ||
    typeof data.requestId !== 'string' ||
    data.requestId.length === 0
  ) {
    return { type: 'ignore', reason: 'invalid' };
  }

  // Before anything else: the same id may wait on two computers, and only the one that asked may hear an answer.
  if (here && 'pc' in data && typeof data.pc === 'string' && data.pc !== here) return { type: 'elsewhere', pc: data.pc };

  // Approving is never a notification action: a legacy "allow" response opens the app like a tap.
  const isAnswerAction = actionIdentifier === APPROVAL_ACTION_REJECT;
  const isDefaultAction =
    actionIdentifier === defaultActionIdentifier ||
    actionIdentifier === APPROVAL_ACTION_ALLOW;
  if (!isAnswerAction && !isDefaultAction) {
    return { type: 'ignore', reason: 'unknown_action' };
  }

  if (isNotificationResponseExpired(responseDateMs, nowSec, ttlSec)) {
    return { type: 'open', reason: 'expired' };
  }

  const rawNonce = 'nonce' in data ? data.nonce : undefined;
  const expectedNonce = expectedNonces.get(data.requestId);
  const hasMatchingNonce =
    typeof rawNonce === 'string' &&
    rawNonce.length > 0 &&
    typeof expectedNonce === 'string' &&
    expectedNonce.length > 0 &&
    constantTimeEqual(rawNonce, expectedNonce);

  if (isDefaultAction) {
    if (pendingRequestIds.has(data.requestId) && hasMatchingNonce) {
      return { type: 'open', requestId: data.requestId, reason: 'tap' };
    }
    return { type: 'open', reason: 'tap' };
  }

  if (!pendingRequestIds.has(data.requestId)) {
    return { type: 'ignore', reason: 'not_pending' };
  }
  if (!hasMatchingNonce || typeof rawNonce !== 'string') {
    return { type: 'ignore', reason: 'nonce_mismatch' };
  }

  return {
    type: 'answer',
    requestId: data.requestId,
    allow: false,
    nonce: rawNonce,
    requiresAuth: requiresLocalAuthForApprovalAction(actionIdentifier, platform),
  };
}
