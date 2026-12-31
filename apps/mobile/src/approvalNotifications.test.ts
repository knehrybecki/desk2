import type { RemotePermissionRequest } from '@desk2/protocol';
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_ACTION_ALLOW,
  APPROVAL_ACTION_REJECT,
  APPROVAL_NOTIFICATION_KIND,
  APPROVAL_NOTIFICATION_REDACTED_BODY,
  APPROVAL_NOTIFICATION_TTL_SEC,
  createEmptyApprovalNotificationState,
  generateApprovalNonce,
  getApprovalActionOptions,
  isNotificationResponseExpired,
  isPermissionRequestExpired,
  markApprovalNotificationDismissed,
  reconcileApprovalNotifications,
  requiresLocalAuthForApprovalAction,
  resolveApprovalNotificationAction,
} from './approvalNotifications';

const DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT';
const NOW_SEC = 1_760_000_000;
const FRESH_TS = NOW_SEC - 30;
const EXPIRED_TS = NOW_SEC - APPROVAL_NOTIFICATION_TTL_SEC;
const FRESH_DATE_MS = (NOW_SEC - 179) * 1000;
const EXPIRED_DATE_MS = (NOW_SEC - APPROVAL_NOTIFICATION_TTL_SEC) * 1000;

function makeRequest(
  overrides: Partial<RemotePermissionRequest> = {}
): RemotePermissionRequest {
  return {
    id: 'mig',
    slug: 'acme-crm-webhook-retry-claude',
    message: 'Run destructive migration on staging database?',
    ts: FRESH_TS,
    ...overrides,
  };
}

describe('approvalNotifications', () => {
  describe('TTL expiry', () => {
    it('skips expired and non-finite requests when reconciling', () => {
      const plan = reconcileApprovalNotifications({
        requests: [
          makeRequest({ id: 'fresh', ts: NOW_SEC - (APPROVAL_NOTIFICATION_TTL_SEC - 1) }),
          makeRequest({ id: 'boundary', ts: EXPIRED_TS }),
          makeRequest({ id: 'nan-ts', ts: Number.NaN }),
        ],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => 'nonce-fresh',
      });

      expect(plan.notify.map((p) => p.id)).toEqual(['fresh']);
      expect(plan.nextState.noncesById.get('fresh')).toBe('nonce-fresh');
      expect(plan.nextState.noncesById.has('boundary')).toBe(false);
      expect(isPermissionRequestExpired(makeRequest({ ts: EXPIRED_TS }), NOW_SEC, 180)).toBe(
        true
      );
      expect(isPermissionRequestExpired(makeRequest({ ts: FRESH_TS }), NOW_SEC, 180)).toBe(
        false
      );
    });

    it('dismisses presented notifications and revokes nonces after TTL expires', () => {
      const req = makeRequest();
      const first = reconcileApprovalNotifications({
        requests: [req],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => 'nonce-1',
      });

      const expiredPlan = reconcileApprovalNotifications({
        requests: [req],
        state: first.nextState,
        appState: 'background',
        enabled: true,
        nowSec: req.ts + APPROVAL_NOTIFICATION_TTL_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
      });

      expect(expiredPlan.dismiss).toEqual(['mig']);
      expect(expiredPlan.nextState.presentedIds.size).toBe(0);
      expect(expiredPlan.nextState.noncesById.has('mig')).toBe(false);
    });

    it('ignores expired notification responses and asks the app to open current prompts', () => {
      const nonces = new Map([['mig', 'nonce-1']]);
      const pending = new Set(['mig']);

      for (const action of [APPROVAL_ACTION_ALLOW, APPROVAL_ACTION_REJECT, DEFAULT_ACTION]) {
        expect(
          resolveApprovalNotificationAction({
            actionIdentifier: action,
            data: {
              kind: APPROVAL_NOTIFICATION_KIND,
              requestId: 'mig',
              nonce: 'nonce-1',
            },
            defaultActionIdentifier: DEFAULT_ACTION,
            platform: 'android',
            responseDateMs: EXPIRED_DATE_MS,
            nowSec: NOW_SEC,
            ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
            pendingRequestIds: pending,
            expectedNonces: nonces,
          })
        ).toEqual({ type: 'open', reason: 'expired' });
      }

      // Missing or NaN response timestamp fails closed when TTL is enforced.
      expect(isNotificationResponseExpired(undefined, NOW_SEC, 180)).toBe(true);
      expect(isNotificationResponseExpired(Number.NaN, NOW_SEC, 180)).toBe(true);
      expect(isNotificationResponseExpired(FRESH_DATE_MS, NOW_SEC, 180)).toBe(false);
    });
  });

  describe('nonce generation and verification', () => {
    it('formats 16 random bytes as a 32-char lowercase hex nonce', () => {
      const nonce = generateApprovalNonce((bytes) => {
        for (let i = 0; i < bytes.length; i += 1) {
          bytes[i] = i;
        }
        return bytes;
      });
      expect(nonce).toBe('000102030405060708090a0b0c0d0e0f');
    });

    it('fails closed and skips scheduling when nonce generation returns null', () => {
      const plan = reconcileApprovalNotifications({
        requests: [makeRequest()],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => null,
      });

      expect(plan.notify).toEqual([]);
      expect(plan.nextState.notifiedIds.size).toBe(0);
      expect(plan.nextState.presentedIds.size).toBe(0);
      expect(plan.nextState.noncesById.size).toBe(0);
    });

    it('a notification of another computer answers nothing here, even with the same request waiting and the right nonce', () => {
      const answer = (pc: string | undefined, actionIdentifier: string) => resolveApprovalNotificationAction({
        actionIdentifier, data: { kind: APPROVAL_NOTIFICATION_KIND, requestId: 'same', nonce: 'n', ...(pc && { pc }) }, defaultActionIdentifier: DEFAULT_ACTION, platform: 'ios',
        responseDateMs: FRESH_DATE_MS, nowSec: NOW_SEC, ttlSec: APPROVAL_NOTIFICATION_TTL_SEC, pendingRequestIds: new Set(['same']), expectedNonces: new Map([['same', 'n']]), here: 'mac',
      });
      for (const action of [APPROVAL_ACTION_REJECT, DEFAULT_ACTION]) expect(answer('pc', action)).toEqual({ type: 'elsewhere', pc: 'pc' });
      expect(answer('mac', APPROVAL_ACTION_REJECT)).toMatchObject({ type: 'answer', requestId: 'same', allow: false });
      expect(answer(undefined, APPROVAL_ACTION_REJECT), 'shown by an older app').toMatchObject({ type: 'answer' });
    });

    it('ignores Reject responses with missing, empty, or mismatched nonce', () => {
      const nonces = new Map([['mig', 'expected-nonce']]);
      const pending = new Set(['mig']);

      for (const badNonce of [undefined, '', 'wrong-nonce', 123]) {
        const decision = resolveApprovalNotificationAction({
          actionIdentifier: APPROVAL_ACTION_REJECT,
          data: {
            kind: APPROVAL_NOTIFICATION_KIND,
            requestId: 'mig',
            nonce: badNonce,
          },
          defaultActionIdentifier: DEFAULT_ACTION,
          platform: 'android',
          responseDateMs: FRESH_DATE_MS,
          nowSec: NOW_SEC,
          ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
          pendingRequestIds: pending,
          expectedNonces: nonces,
        });
        expect(decision).toEqual({ type: 'ignore', reason: 'nonce_mismatch' });
      }

      // Body tap with invalid nonce opens the prompt screen without trusting requestId.
      expect(
        resolveApprovalNotificationAction({
          actionIdentifier: DEFAULT_ACTION,
          data: {
            kind: APPROVAL_NOTIFICATION_KIND,
            requestId: 'mig',
            nonce: 'wrong-nonce',
          },
          defaultActionIdentifier: DEFAULT_ACTION,
          platform: 'android',
          responseDateMs: FRESH_DATE_MS,
          nowSec: NOW_SEC,
          ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
          pendingRequestIds: pending,
          expectedNonces: nonces,
        })
      ).toEqual({ type: 'open', reason: 'tap' });
    });

    it('stores the scheduled nonce in payload data and state', () => {
      const plan = reconcileApprovalNotifications({
        requests: [makeRequest()],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => 'deadbeef',
      });

      expect(plan.notify).toHaveLength(1);
      expect(plan.notify[0].data).toEqual({
        kind: APPROVAL_NOTIFICATION_KIND,
        requestId: 'mig',
        nonce: 'deadbeef',
      });
      expect(plan.nextState.noncesById.get('mig')).toBe('deadbeef');
    });
  });

  it('opens the list for a notification that came through Apple, and never answers from it', () => {
    const tap = (actionIdentifier: string) => resolveApprovalNotificationAction({
      actionIdentifier, data: { kind: 'desk_push' }, defaultActionIdentifier: DEFAULT_ACTION, platform: 'ios',
      responseDateMs: Date.now(), nowSec: 0, ttlSec: 1, pendingRequestIds: new Set(['a']), expectedNonces: new Map(),
    });
    expect(tap(DEFAULT_ACTION)).toEqual({ type: 'open', reason: 'tap' });
    expect(tap(APPROVAL_ACTION_REJECT).type).toBe('ignore');
  });

  describe('pending request membership', () => {
    it('ignores Reject when requestId is not in current pendingRequests', () => {
      const decision = resolveApprovalNotificationAction({
        actionIdentifier: APPROVAL_ACTION_REJECT,
        data: {
          kind: APPROVAL_NOTIFICATION_KIND,
          requestId: 'mig',
          nonce: 'valid-nonce',
        },
        defaultActionIdentifier: DEFAULT_ACTION,
        platform: 'ios',
        responseDateMs: FRESH_DATE_MS,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        pendingRequestIds: new Set(['other']),
        expectedNonces: new Map([['mig', 'valid-nonce']]),
      });

      expect(decision).toEqual({ type: 'ignore', reason: 'not_pending' });
    });

    it('strips requestId on body tap when request is no longer pending', () => {
      const decision = resolveApprovalNotificationAction({
        actionIdentifier: DEFAULT_ACTION,
        data: {
          kind: APPROVAL_NOTIFICATION_KIND,
          requestId: 'mig',
          nonce: 'valid-nonce',
        },
        defaultActionIdentifier: DEFAULT_ACTION,
        platform: 'ios',
        responseDateMs: FRESH_DATE_MS,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        pendingRequestIds: new Set(),
        expectedNonces: new Map([['mig', 'valid-nonce']]),
      });

      expect(decision).toEqual({ type: 'open', reason: 'tap' });
    });
  });

  describe('platform authentication requirements and redaction', () => {
    it('requires foreground app opening on Android and auth on both platforms for Reject', () => {
      expect(getApprovalActionOptions(APPROVAL_ACTION_REJECT, 'android')).toEqual({
        opensAppToForeground: true,
        isAuthenticationRequired: true,
        isDestructive: true,
      });
      expect(getApprovalActionOptions(APPROVAL_ACTION_REJECT, 'ios')).toEqual({
        opensAppToForeground: false,
        isAuthenticationRequired: true,
        isDestructive: true,
      });

      for (const platform of ['android', 'unknown']) {
        expect(requiresLocalAuthForApprovalAction(APPROVAL_ACTION_REJECT, platform)).toBe(true);
        expect(requiresLocalAuthForApprovalAction(DEFAULT_ACTION, platform)).toBe(false);
        // Approving is not a notification action, so it never asks for the in-app check either.
        expect(requiresLocalAuthForApprovalAction(APPROVAL_ACTION_ALLOW, platform)).toBe(false);
      }
      // iOS: the system requires unlock before delivering the background action.
      expect(requiresLocalAuthForApprovalAction(APPROVAL_ACTION_REJECT, 'ios')).toBe(false);
    });

    it('a legacy Allow response never answers: it opens the app on the request, like a tap', () => {
      const pending = new Set(['mig']);
      const nonces = new Map([['mig', 'valid-nonce']]);
      for (const platform of ['android', 'ios']) {
        const base = {
          data: { kind: APPROVAL_NOTIFICATION_KIND, requestId: 'mig', nonce: 'valid-nonce' },
          defaultActionIdentifier: DEFAULT_ACTION,
          platform,
          responseDateMs: FRESH_DATE_MS,
          nowSec: NOW_SEC,
          ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
          pendingRequestIds: pending,
          expectedNonces: nonces,
        };
        const allow = resolveApprovalNotificationAction({ ...base, actionIdentifier: APPROVAL_ACTION_ALLOW });
        expect(allow).toEqual({ type: 'open', requestId: 'mig', reason: 'tap' });
        expect(allow).toEqual(
          resolveApprovalNotificationAction({ ...base, actionIdentifier: DEFAULT_ACTION })
        );
      }
    });

    it('marks a valid Reject decision as requiring in-app auth on Android only', () => {
      const pending = new Set(['mig']);
      const nonces = new Map([['mig', 'valid-nonce']]);

      for (const platform of ['android', 'ios']) {
        expect(
          resolveApprovalNotificationAction({
            actionIdentifier: APPROVAL_ACTION_REJECT,
            data: {
              kind: APPROVAL_NOTIFICATION_KIND,
              requestId: 'mig',
              nonce: 'valid-nonce',
            },
            defaultActionIdentifier: DEFAULT_ACTION,
            platform,
            responseDateMs: FRESH_DATE_MS,
            nowSec: NOW_SEC,
            ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
            pendingRequestIds: pending,
            expectedNonces: nonces,
          })
        ).toEqual({
          type: 'answer',
          requestId: 'mig',
          allow: false,
          nonce: 'valid-nonce',
          requiresAuth: platform === 'android',
        });
      }
    });

    it('says nothing about the agent, its project or the request', () => {
      const { notify: [notice] } = reconcileApprovalNotifications({
        requests: [makeRequest({ message: 'Secret SQL DROP TABLE command' })],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => 'nonce-a',
      });
      expect(notice).toMatchObject({ title: 'Desk', body: APPROVAL_NOTIFICATION_REDACTED_BODY });
      expect(JSON.stringify(notice)).not.toMatch(/Secret|webhook|claude/i);
    });
  });

  describe('disabling and dismissal', () => {
    it('dismisses presented notifications and revokes nonces when disabled', () => {
      const req = makeRequest();
      const first = reconcileApprovalNotifications({
        requests: [req],
        state: createEmptyApprovalNotificationState(),
        appState: 'background',
        enabled: true,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
        generateNonce: () => 'nonce-1',
      });

      const disabled = reconcileApprovalNotifications({
        requests: [req],
        state: first.nextState,
        appState: 'background',
        enabled: false,
        nowSec: NOW_SEC,
        ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
      });

      expect(disabled.dismiss).toEqual(['mig']);
      expect(disabled.notify).toEqual([]);
      expect(disabled.nextState.presentedIds.size).toBe(0);
      expect(disabled.nextState.noncesById.size).toBe(0);
    });

    it('removes both presented id and nonce in markApprovalNotificationDismissed', () => {
      const state = {
        notifiedIds: new Set(['mig']),
        presentedIds: new Set(['mig']),
        noncesById: new Map([['mig', 'nonce-1']]),
      };
      const updated = markApprovalNotificationDismissed(state, 'mig');
      expect(updated.presentedIds.has('mig')).toBe(false);
      expect(updated.noncesById.has('mig')).toBe(false);
      expect(markApprovalNotificationDismissed(updated, 'mig')).toBe(updated);
    });

    it('ignores malformed payloads and unknown actions', () => {
      expect(
        resolveApprovalNotificationAction({
          actionIdentifier: APPROVAL_ACTION_ALLOW,
          data: { kind: 'other', requestId: 'mig' },
          defaultActionIdentifier: DEFAULT_ACTION,
          pendingRequestIds: new Set(['mig']),
          expectedNonces: new Map([['mig', 'nonce-1']]),
        })
      ).toEqual({ type: 'ignore', reason: 'invalid' });

      expect(
        resolveApprovalNotificationAction({
          actionIdentifier: 'unexpected',
          data: { kind: APPROVAL_NOTIFICATION_KIND, requestId: 'mig', nonce: 'nonce-1' },
          defaultActionIdentifier: DEFAULT_ACTION,
          pendingRequestIds: new Set(['mig']),
          expectedNonces: new Map([['mig', 'nonce-1']]),
        })
      ).toEqual({ type: 'ignore', reason: 'unknown_action' });
    });
  });
});
