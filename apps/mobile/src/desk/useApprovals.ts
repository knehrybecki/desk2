import type { RemoteBotReply, RemotePermissionRequest } from '@desk2/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform, type AppStateStatus } from 'react-native';
import {
  APPROVAL_NOTIFICATION_TTL_SEC, APPROVAL_RESPONSE_TTL_SEC, createEmptyApprovalNotificationState, markApprovalNotificationDismissed,
  reconcileApprovalNotifications, resolveApprovalNotificationAction,
  type ApprovalNotificationState,
} from '../approvalNotifications';
import {
  authenticateForApprovalAction, dismissAllApprovalNotifications, dismissApprovalNotification, generateApprovalNotificationNonce,
  presentApprovalNotification, presentBotReplyNotification, registerApprovalNotificationCategory,
  notificationPermission, requestApprovalNotificationPermission, subscribeToApprovalNotificationResponses,
} from '../approvalNotificationService';
import { loadBotReplyState, persistBotReplies } from '../botReplyStore';
import type { Messages } from '../i18n';
import { DeskRemoteError, type IrohTransport } from '../irohTransport';
import { noticeText } from '../ntfy';
import { approvalBlock, describePermission } from '../permissionView';
import { loadNotices, saveNotices } from './memory';
import type { Words } from './words';

const POLL_MS = 5000;

const same = (a: RemotePermissionRequest, b: RemotePermissionRequest) =>
  a.id === b.id && a.slug === b.slug && a.message === b.message && a.ts === b.ts && a.tool === b.tool && a.input === b.input && a.inputTruncated === b.inputTruncated
  && a.agent === b.agent && a.expiresAt === b.expiresAt;
const sameList = (a: RemotePermissionRequest[], b: RemotePermissionRequest[]) => a.length === b.length && a.every((r, i) => same(r, b[i]));

function askForNotices(w: Words, blocked: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(w.noticesTitle, blocked ? w.noticesBlocked : w.noticesText, [
      { text: w.noticesLater, style: 'cancel', onPress: () => resolve(false) },
      { text: blocked ? w.openSettings : w.noticesOn, onPress: () => resolve(true) },
    ], { cancelable: false });
  });
}

/** What waits for the user: questions of the agents and replies of the bots, with their notifications. */
export function useApprovals({ transport, off, quiet, t, w, locale, name = '', notify, onOpen, onElsewhere, onPush }: {
  transport: IrohTransport; t: Messages; w: Words; locale: string;
  /** Kinds that no phone is told about. */
  off: readonly string[];
  /** The silence of "Done for today" goes on: nothing is shown, and all of it waits in the list. */
  quiet: () => Promise<boolean>;
  notify: (text: string) => void;
  /** The computer on the screen, once the phone has several: the title of its notifications. */
  name?: string;
  /** A notification of another computer was touched. */
  onElsewhere?: (node: string) => void;
  /** One that came through the server, with its tag and its kind. */
  onPush?: (tag: string, what: string) => void;
  /** A notification was tapped: show this request, or the list. */
  onOpen: (requestId?: string) => void;
}) {
  const [requests, setRequests] = useState<RemotePermissionRequest[]>([]);
  const [replies, setReplies] = useState<RemoteBotReply[]>([]);
  const [enabled, setEnabled] = useState(false);
  /** The switch has been read, or the user is being asked; until then `enabled` says nothing. */
  const [known, setKnown] = useState(false);
  /** Not allowed in the settings of the phone, and only there it can change. */
  const [blocked, setBlocked] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [appState, setAppState] = useState<string | null | undefined>(() => AppState.currentState);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const requestsRef = useRef(requests);
  const repliesRef = useRef<RemoteBotReply[]>([]);
  const lastReply = useRef<string | null>(null);
  const shown = useRef<ApprovalNotificationState>(createEmptyApprovalNotificationState());
  const handled = useRef<Set<string>>(new Set());
  const toggling = useRef(false);
  /** The user went to the settings of the phone to allow notifications. */
  const inSettings = useRef(false);
  const busy = useRef(false);
  const live = useRef({ enabled, notify, t, w, onOpen, onElsewhere, onPush, off, locale, name });
  live.current = { enabled, notify, t, w, onOpen, onElsewhere, onPush, off, locale, name };
  const node = transport.host?.node ?? null;

  const take = useCallback((next: RemotePermissionRequest[]) => {
    if (!sameList(requestsRef.current, next)) requestsRef.current = next;
    setRequests(requestsRef.current);
  }, []);

  useEffect(() => {
    registerApprovalNotificationCategory({ reject: t.notifActionReject, channelName: t.notifChannelName, reply: w.reply, send: w.send, message: w.message }).catch(() => {});
  }, [locale]); // eslint-disable-line react-hooks/exhaustive-deps -- the texts change only with the language

  useEffect(() => {
    let active = true;
    let fetching = false;
    let asking = false;
    // The listener below also tells whether the app is in front, so it stays without a computer.
    const poll = () => {
      if (!node) return;
      void pollReplies();
      if (shown.current.presentedIds.size > 0) setNowSec(Math.floor(Date.now() / 1000));
      // One at a time: a silent computer answers none of them, and they would only pile up.
      if (asking) return;
      asking = true;
      transport.listPermissions().then((next) => { if (active) take(next); }).catch((e) => {
        // A question that this phone may no longer answer must not stay on the screen.
        if (active && e instanceof DeskRemoteError && (e.code === 'forbidden' || e.code === 'unauthorized')) take([]);
      }).finally(() => { asking = false; });
    };
    const hydrated = node
      ? loadBotReplyState(node).then((state) => {
          if (!active) return;
          lastReply.current = state.lastAck;
          repliesRef.current = state.replies;
          setReplies(state.replies);
        })
      : Promise.resolve();
    const pollReplies = async () => {
      if (fetching || !node) return;
      fetching = true;
      try {
        await hydrated;
        if (!active) return;
        const batch = await transport.botReplies(lastReply.current);
        if (!active || !batch.length) return;
        const result = await persistBotReplies(node, repliesRef.current, batch);
        if (!active) return;
        if (result.stored !== repliesRef.current) {
          repliesRef.current = result.stored;
          setReplies(result.stored);
        }
        if (result.lastAck !== null) lastReply.current = result.lastAck;
        if (!result.newlyStored.length || await quiet()) return;
        for (const reply of result.newlyStored) {
          const now = live.current;
          const title = [now.name, `${reply.name}: ${reply.failed ? now.t.botRunFailed : now.t.botRunDone}`].filter(Boolean).join(' · ');
          if (AppState.currentState === 'active') now.notify(title);
          // On Android the service tells about it; two notifications of one reply would come.
          else if (now.enabled && Platform.OS !== 'android' && !now.off.includes('botReply')) await presentBotReplyNotification(reply.id, noticeText('botReply', now.locale), now.name || 'Desk').catch(() => {});
        }
      } catch {
        // A lost response is retried with the same ack.
      } finally {
        fetching = false;
      }
    };
    poll();
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      setAppState(next);
      poll();
    });
    const timer = setInterval(poll, POLL_MS);
    return () => { active = false; sub.remove(); clearInterval(timer); };
  }, [node, quiet, take, transport]);

  const asksOff = off.includes('approval');
  useEffect(() => {
    const plan = reconcileApprovalNotifications({
      // On Android the service tells about them, also while this app sleeps.
      requests, state: shown.current, appState, enabled: enabled && !asksOff && Platform.OS !== 'android', redactedBody: t.notifApprovalRedactedBody, pc: node ? { node, name: live.current.name } : undefined,
      nowSec: Math.max(nowSec, Math.floor(Date.now() / 1000)), ttlSec: APPROVAL_NOTIFICATION_TTL_SEC, generateNonce: generateApprovalNotificationNonce,
    });
    shown.current = plan.nextState;
    for (const id of plan.dismiss) dismissApprovalNotification(id).catch(() => {});
    if (!plan.notify.length) return;
    void quiet().then((silent) => {
      // Answered in the meantime, it is no longer among the shown ones.
      if (!silent) for (const payload of plan.notify) if (shown.current.presentedIds.has(payload.id)) presentApprovalNotification(payload).catch(() => {});
    });
  }, [appState, asksOff, enabled, node, nowSec, quiet, requests, t.notifApprovalRedactedBody]);

  const settle = useCallback(async (id: string) => {
    dismissApprovalNotification(id).catch(() => {});
    shown.current = markApprovalNotificationDismissed(shown.current, id);
    // Answered: off the screen at once, whatever the next reading says.
    take(requestsRef.current.filter((r) => r.id !== id));
    await transport.listPermissions().then(take).catch(() => {});
  }, [take, transport]);

  /** `seen` is the request as it was on the screen: only that one may be allowed. Resolves to whether the computer took the answer. */
  const answer = useCallback(async (seen: RemotePermissionRequest, allow: boolean): Promise<boolean> => {
    if (busy.current) return false;
    const { t: text, w: words, notify: tell } = live.current;
    if (allow) {
      const now = requestsRef.current.find((r) => r.id === seen.id);
      const block = now && approvalBlock(now, Math.floor(Date.now() / 1000));
      if (!now || block) {
        tell(!now || block === 'stale' ? text.approvalStale : block === 'truncated' ? text.approvalTruncated : text.approvalDetailsMissing);
        return false;
      }
      if (describePermission(now).full !== describePermission(seen).full) { tell(words.stale); return false; }
    }
    busy.current = true;
    setAnswering(true);
    try {
      await transport.answerPermission(seen.id, allow);
      tell(allow ? words.allowed : words.rejected);
      await settle(seen.id);
      return true;
    } catch (e) {
      // Answered on the computer, lapsed, or the agent went away: nothing was done, and the card goes.
      if (e instanceof DeskRemoteError && e.code === 'stale') {
        tell(text.approvalStale);
        await settle(seen.id);
      } else tell(words.failed(e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      busy.current = false;
      setAnswering(false);
    }
  }, [settle, transport]);

  // A tap on a notification opens the request; only "Reject" may answer from there, after the phone's lock.
  useEffect(() => subscribeToApprovalNotificationResponses({
    handledKeys: handled.current,
    getPendingRequestIds: () => new Set(requestsRef.current.map((r) => r.id)),
    getExpectedNonces: () => shown.current.noncesById,
    here: node,
    ttlSec: APPROVAL_RESPONSE_TTL_SEC,
    onDecision: (decision, meta) => {
      if (decision.type === 'elsewhere') { live.current.onElsewhere?.(decision.pc); return; }
      if (decision.type === 'open' && decision.from && live.current.onPush) { live.current.onPush(decision.from, decision.what ?? ''); return; }
      if (decision.type === 'open') { live.current.onOpen(decision.requestId ?? undefined); return; }
      if (decision.type !== 'answer') return;
      const run = async () => {
        if (decision.requiresAuth) {
          const { t: text } = live.current;
          const known = await authenticateForApprovalAction(decision.allow, { allowPrompt: text.notifAuthAllowPrompt, rejectPrompt: text.notifAuthRejectPrompt });
          if (!known) {
            live.current.notify(live.current.t.notifAuthFailedToast);
            live.current.onOpen(decision.requestId);
            return;
          }
        }
        // The question may have been answered or replaced while the phone asked for the finger.
        const again = resolveApprovalNotificationAction({
          actionIdentifier: meta.actionIdentifier, data: meta.data, defaultActionIdentifier: meta.defaultActionIdentifier, platform: Platform.OS,
          responseDateMs: meta.responseDateMs, nowSec: Math.floor(Date.now() / 1000), ttlSec: APPROVAL_RESPONSE_TTL_SEC, here: node,
          pendingRequestIds: new Set(requestsRef.current.map((r) => r.id)), expectedNonces: shown.current.noncesById,
        });
        if (again.type === 'open') { live.current.onOpen(again.requestId ?? undefined); return; }
        if (again.type !== 'answer') return;
        await transport.answerPermission(again.requestId, again.allow);
        await settle(again.requestId);
      };
      run().catch(() => {});
    },
  }), [node, settle, transport]);

  const setNotices = useCallback(async (on: boolean) => {
    if (toggling.current) return;
    toggling.current = true;
    try {
      const before = on ? await notificationPermission() : 'granted';
      if (before === 'blocked' || (before === 'ask' && Platform.OS === 'android')) {
        // Android shows its own question without a reason, and after two refusals not at all; an iPhone
        // asks only once.
        setKnown(true);
        const { w: words } = live.current;
        const yes = await askForNotices(words, before === 'blocked');
        if (yes && before === 'blocked') {
          inSettings.current = true;
          await Linking.openSettings().catch(() => {});
          return;
        }
        if (!yes) {
          setEnabled(false);
          await saveNotices(false);
          return;
        }
      }
      const granted = on && await requestApprovalNotificationPermission();
      setEnabled(granted);
      // A second refusal is final, and Android then asks no more.
      if (on) setBlocked(!granted && (await notificationPermission()) === 'blocked');
      if (!granted) dismissAllApprovalNotifications().catch(() => {});
      if (on && !granted) live.current.notify(live.current.t.settingsApprovalNotifsDenied);
      await saveNotices(granted);
    } finally {
      toggling.current = false;
      setKnown(true);
    }
  }, []);

  const allowInPhone = useCallback(() => {
    inSettings.current = true;
    Linking.openSettings().catch(() => { inSettings.current = false; });
  }, []);

  // The permission may have changed in the settings of the phone, also without a word from here.
  useEffect(() => {
    if (appState !== 'active' || !known || toggling.current) return;
    let active = true;
    const asked = inSettings.current;
    inSettings.current = false;
    void (async () => {
      const [now, saved] = await Promise.all([notificationPermission(), loadNotices()]);
      if (!active || toggling.current) return;
      setBlocked(now === 'blocked');
      if (now === 'granted') {
        if (!live.current.enabled && (asked || saved !== false)) await setNotices(true);
      } else if (asked) await saveNotices(false);
      // Not saved: with the permission back, the switch goes back too.
      else setEnabled(false);
    })().catch(() => {});
    return () => { active = false; };
  }, [appState, known, setNotices]);

  // On from the first connection: a phone that stays silent about questions is of little use.
  useEffect(() => {
    if (!node) return;
    let active = true;
    void loadNotices().then((saved) => { if (!active) return; if (saved === false) setKnown(true); else void setNotices(true); });
    return () => { active = false; };
  }, [node, setNotices]);

  return { requests, replies, enabled, known, blocked, setNotices, allowInPhone, answer, answering, active: appState === 'active' };
}
