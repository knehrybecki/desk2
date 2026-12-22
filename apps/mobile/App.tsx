import { useNtfy } from './src/useNtfy';
import { genericMessage } from './src/ntfy';
import type { RemoteBotReply } from '@desk2/protocol';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Linking,
  Platform,
  StyleSheet,
  View,
  type AppStateStatus,
} from 'react-native';
import {
  SafeAreaProvider,
  initialWindowMetrics,
} from 'react-native-safe-area-context';
import {
  APPROVAL_NOTIFICATION_TTL_SEC,
  createEmptyApprovalNotificationState,
  markApprovalNotificationDismissed,
  reconcileApprovalNotifications,
  resolveApprovalNotificationAction,
  type ApprovalNotificationState,
  type ApprovalRequestSource,
} from './src/approvalNotifications';
import {
  authenticateForApprovalAction,
  configureApprovalNotificationHandler,
  dismissAllApprovalNotifications,
  dismissApprovalNotification,
  generateApprovalNotificationNonce,
  presentApprovalNotification,
  presentBotReplyNotification,
  registerApprovalNotificationCategory,
  requestApprovalNotificationPermission,
  subscribeToApprovalNotificationResponses,
} from './src/approvalNotificationService';
import { loadBotReplyState, persistBotReplies } from './src/botReplyStore';
import { ApprovalBanner } from './src/components/ApprovalBanner';
import { ApprovalSheet } from './src/components/ApprovalSheet';
import { BotSheet } from './src/components/BotSheet';
import { HostSheet } from './src/components/HostSheet';
import { ModelSheet } from './src/components/ModelSheet';
import { MoreSheet } from './src/components/MoreSheet';
import { PlusSheet } from './src/components/PlusSheet';
import { ToastBanner } from './src/components/ToastBanner';
import { liveMetadata, liveRoute, notificationDay } from './src/liveData';
import { liveTexts } from './src/liveTexts';
import { useDictation } from './src/useDictation';
import { useSessionOutput } from './src/useSessionOutput';
import { mapIrohHomeCards } from './src/homeMapping';
import { approvalBlock, describePermission, type ApprovalBlock } from './src/permissionView';
import { DeskRemoteError } from './src/irohTransport';
import { I18nProvider, formatString, useI18n, type Messages } from './src/i18n';
import { CallScreen } from './src/screens/CallScreen';
import { ChangesScreen } from './src/screens/ChangesScreen';
import { NotificationsScreen } from './src/screens/NotificationsScreen';
import { PairingScreen } from './src/screens/PairingScreen';
import { PermissionScreen } from './src/screens/PermissionScreen';
import { SessionScreen } from './src/screens/SessionScreen';
import { SessionsScreen } from './src/screens/SessionsScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { StartScreen } from './src/screens/StartScreen';
import { ThemeProvider, useTheme } from './src/theme';
import { useDeskTransport, type DeskTransportState } from './src/useDeskTransport';
import { useLiveCall } from './src/useLiveCall';
import {
  type DeskDemoMetadata,
  type DeskTransport,
  type RemoteDeskInfo,
  type RemoteDevice,
  type RemotePermissionRequest,
  type RemoteSession,
  type RemoteSettings,
} from './src/transport';
import type {
  BotCard,
  CallLine,
  ChatMessage,
  DiffFile,
  EnrichedSession,
  GitStage,
  HostDescriptor,
  HostRouteDisplay,
  NetMode,
  NotificationItem,
  PermModeId,
  ScreenId,
  TermLine,
} from './src/types';

const PERMISSION_POLL_INTERVAL_MS = 5000;

configureApprovalNotificationHandler();

function samePermissions(
  prev: RemotePermissionRequest[],
  next: RemotePermissionRequest[]
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.slug !== b.slug ||
      a.message !== b.message ||
      a.ts !== b.ts ||
      a.tool !== b.tool || a.input !== b.input || a.inputTruncated !== b.inputTruncated
    ) {
      return false;
    }
  }
  return true;
}

function clockNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function replyFor(text: string, tab: number, isEn: boolean): string {
  if (tab === 1) {
    return isEn
      ? 'Added an extra edge-case test to tests/queue.test.ts and ran pnpm test. All 12 tests pass.'
      : 'Dopisałem dodatkowy przypadek brzegowy do tests/queue.test.ts i uruchomiłem pnpm test. Wszystkie 12 testów przechodzi.';
  }
  if (/test|ci|check/i.test(text)) {
    return isEn
      ? 'Checked CI status for PR #418: unit tests and lint are green, build is still running.'
      : 'Sprawdziłem status checków dla PR #418: testy jednostkowe i lint są zielone, build w trakcie.';
  }
  if (/migracj|migrat|staging|zgoda|approv/i.test(text)) {
    return isEn
      ? 'The migration only targets the staging database and adds a unique index on event_id. Waiting for your decision.'
      : 'Migracja dotyczy wyłącznie bazy staging i dodaje unikalny indeks na kolumnie event_id. Czekam na decyzję.';
  }
  return isEn
    ? 'Got it. I will check this section in worktree webhook-retry and let you know when changes are ready for review.'
    : 'Przyjęte. Sprawdzę ten fragment w worktree webhook-retry i dam znać, gdy zmiany będą gotowe do przeglądu.';
}

function buildRouteDisplay(
  host: HostDescriptor,
  netMode: NetMode,
  t: Messages
): HostRouteDisplay {
  const useTunnel = host.alwaysTunnel || netMode === 'internet';
  if (useTunnel) {
    return {
      isLan: false,
      isTunnel: true,
      kind: 'relay',
      latencyMs: host.tunnelMs,
      full: formatString(t.routeTunnelFull, { host: host.tunnelHost }),
      short: formatString(t.routeTunnelShort, {
        host: host.tunnelHost,
        ms: host.tunnelMs,
      }),
      lat: `${host.tunnelMs} ms`,
      sheetDesc: formatString(t.routeTunnelSheet, { host: host.tunnelHost }),
    };
  }
  return {
    isLan: true,
    isTunnel: false,
    kind: 'lan',
    latencyMs: host.lanMs,
    full: formatString(t.routeLanFull, { ip: host.lanIp, note: host.lanNote }),
    short: formatString(t.routeLanShort, { ip: host.lanIp, ms: host.lanMs }),
    lat: `${host.lanMs} ms`,
    sheetDesc: formatString(t.routeLanSheet, { ip: host.lanIp, note: host.lanNote }),
  };
}

export function DeskMobileShell({
  transport,
  deskNotice,
  onPairLink,
}: {
  transport: DeskTransport;
  deskNotice: DeskTransportState['notice'];
  onPairLink?: (url: string) => Promise<boolean>;
}) {
  const { theme, platformStyle, reducedMotion } = useTheme();
  const { t, locale } = useI18n();
  const isEn = locale === 'en';
  const realText = liveTexts(locale);
  const ntfy = useNtfy(transport);

  const [meta, setMeta] = useState<DeskDemoMetadata | null>(null);
  const [devices, setDevices] = useState<RemoteDevice[]>([]);
  const [remoteSettings, setRemoteSettings] = useState<RemoteSettings>({
    relayUrl: null,
    cloudflareTunnel: null,
  });
  const [sessions, setSessions] = useState<EnrichedSession[]>([]);
  const [rawSessions, setRawSessions] = useState<RemoteSession[]>([]);
  const [deskInfo, setDeskInfo] = useState<RemoteDeskInfo | null>(null);
  const [deskLatencyMs, setDeskLatencyMs] = useState<number | null>(null);
  const [deskConnected, setDeskConnected] = useState(false);
  const [previewsBySlug, setPreviewsBySlug] = useState<Record<string, string>>({});
  const [pendingRequests, setPendingRequests] = useState<RemotePermissionRequest[]>([]);
  // The desktop refuses terminal features for this phone: shown as a state, not as an empty list.
  const [accessOff, setAccessOff] = useState(false);
  const accessOffRef = useRef(false);
  // The session the user opened from the list: what the chat and terminal send to.
  const [activeSlug, setActiveSlug] = useState<string | null>(null);

  // Navigation & overlays
  const [screen, setScreen] = useState<ScreenId>('start');
  const [sesjaTab, setSesjaTab] = useState(0);
  const [netMode, setNetMode] = useState<NetMode>('lan');
  const [hostId, setHostId] = useState('mbp');

  const [hostSheet, setHostSheet] = useState(false);
  const [modelSheet, setModelSheet] = useState(false);
  const [plusSheet, setPlusSheet] = useState(false);
  const [moreMenu, setMoreMenu] = useState(false);
  const [botSheetId, setBotSheetId] = useState<string | null>(null);
  const [bannerOn, setBannerOn] = useState(false);
  const [approvalSheetId, setApprovalSheetId] = useState<string | null>(null);

  // Pairing
  const [pairDone, setPairDone] = useState(false);
  const [pairManualOpen, setPairManualOpen] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [tunnelOn, setTunnelOn] = useState(false);
  const [tunnelStep, setTunnelStep] = useState(0);

  // Session chat
  const [workedOpen, setWorkedOpen] = useState(false);
  const [claudeMsgs, setClaudeMsgs] = useState<ChatMessage[]>([]);
  const [codexMsgs, setCodexMsgs] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [replying, setReplying] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveSending, setLiveSending] = useState(false);
  const sendingRef = useRef(false);
  const selectedSlugRef = useRef(activeSlug);
  selectedSlugRef.current = activeSlug;
  const [modelIdx, setModelIdx] = useState(0);
  const [effortIdx, setEffortIdx] = useState(2);
  const [permId, setPermId] = useState<PermModeId>('full');

  // Terminal
  const [termLog, setTermLog] = useState<TermLine[]>([]);
  const [termInput, setTermInput] = useState('');
  const [termCtrl, setTermCtrl] = useState(false);
  const [termHistIdx, setTermHistIdx] = useState(-1);

  // Git changes
  const [diffFiles, setDiffFiles] = useState<DiffFile[]>([]);
  const [commitMsg, setCommitMsg] = useState(
    'fix: limit ponowień i klucz event.id w kolejce'
  );
  const [gitStage, setGitStage] = useState<GitStage>('edit');
  const [pushPct, setPushPct] = useState(0);

  // Call screen
  const [callState, setCallState] = useState<'ringing' | 'live'>('ringing');
  const [callSec, setCallSec] = useState(0);
  const [callLines, setCallLines] = useState<CallLine[]>([]);
  const [callMuted, setCallMuted] = useState(false);
  const [callSpeaker, setCallSpeaker] = useState(false);
  const [callTextMode, setCallTextMode] = useState(false);
  const [callDraft, setCallDraft] = useState('');
  const [callApproved, setCallApproved] = useState(false);

  // Notifications & toast
  const [botReplies, setBotReplies] = useState<RemoteBotReply[]>([]);
  const botRepliesRef = useRef<RemoteBotReply[]>([]);
  const lastReply = useRef<string | null>(null);
  const [readIds, setReadIds] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState('');
  const [approvalNotificationsEnabled, setApprovalNotificationsEnabled] = useState(false);
  const [focusedPermissionId, setFocusedPermissionId] = useState<string | null>(null);
  const [appState, setAppState] = useState<string | null | undefined>(
    () => AppState.currentState
  );
  const [notifNowSec, setNotifNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const liveOutput = useSessionOutput(transport, activeSlug, transport.kind === 'iroh' && screen === 'sesja' && appState === 'active');
  const dictation = useDictation(transport.kind === 'iroh' && screen === 'sesja' && !!activeSlug && appState === 'active',
    text => setDraft(prev => (prev.trimEnd() + ' ' + text).trimStart()), activeSlug);


  // Timer & notification refs
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const callTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Set below once the real call exists (navigate is defined before it).
  const openCallRef = useRef<() => void>(() => {});
  const pushTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dictateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const msgCounterRef = useRef(1);
  const notifStateRef = useRef<ApprovalNotificationState>(
    createEmptyApprovalNotificationState()
  );
  const pendingRequestsRef = useRef<RemotePermissionRequest[]>([]);
  const categoryLocaleRef = useRef<string | null>(null);
  const togglingNotifsRef = useRef(false);
  // Neither AsyncStorage nor expo-secure-store is a dependency yet, so handled keys stay in memory.
  const handledNotifResponsesRef = useRef<Set<string>>(new Set());
  const authUiRef = useRef({
    allowPrompt: t.notifAuthAllowPrompt,
    rejectPrompt: t.notifAuthRejectPrompt,
    failedToast: t.notifAuthFailedToast,
    notify: (_message: string) => {},
  });

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  const stopCallTimers = useCallback(() => {
    if (callTickRef.current) {
      clearInterval(callTickRef.current);
      callTickRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => clearTimeout(id));
      timersRef.current = [];
      if (callTickRef.current) clearInterval(callTickRef.current);
      if (pushTickRef.current) clearInterval(pushTickRef.current);
      if (streamTickRef.current) clearInterval(streamTickRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (dictateTimerRef.current) clearTimeout(dictateTimerRef.current);
    };
  }, []);

  const notify = useCallback(
    (message: string) => {
      setNotice(message);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (!reducedMotion) {
        noticeTimerRef.current = setTimeout(() => setNotice(''), 3200);
      }
    },
    [reducedMotion]
  );

  const markAccess = useCallback(
    (off: boolean) => {
      if (accessOffRef.current === off) return;
      accessOffRef.current = off;
      setAccessOff(off);
      if (off) notify(t.accessOffToast);
    },
    [notify, t.accessOffToast]
  );

  const loadTransportData = useCallback(async () => {
    // Each part loads on its own: a refusal of one (terminal access off) must not take the
    // whole home screen with it.
    const [metaR, sessionsR, permsR, devsR, settingsR, infoR] = await Promise.allSettled([
      transport.getMetadata(),
      transport.listSessions(),
      transport.listPermissions(),
      transport.getDevices(),
      transport.getSettings(),
      transport.getDeskInfo(),
    ]);
    if (metaR.status === 'rejected') throw metaR.reason;
    const fetchedSessions = sessionsR.status === 'fulfilled' ? sessionsR.value : [];
    const perms = permsR.status === 'fulfilled' ? permsR.value : [];
    const devs = devsR.status === 'fulfilled' ? devsR.value : [];
    const settings = settingsR.status === 'fulfilled' ? settingsR.value : null;
    const deskInfoRes = infoR.status === 'fulfilled' ? infoR.value : null;
    const node = 'host' in transport ? (transport as { host?: { node: string } | null }).host?.node : undefined;
    const m = transport.kind === 'iroh'
      ? liveMetadata(fetchedSessions, deskInfoRes?.info ?? null, node ?? 'unpaired')
      : metaR.value;
    if (permsR.status === 'fulfilled') markAccess(false);
    else if (permsR.reason instanceof DeskRemoteError && permsR.reason.code === 'forbidden') {
      markAccess(true);
    }
    if (sessionsR.status === 'rejected' && sessionsR.reason instanceof Error) {
      notify(sessionsR.reason.message);
    }

    const enrichedBySlug = new Map(m.enrichedSessions.map((s) => [s.slug, s]));
    const mergedSessions: EnrichedSession[] = fetchedSessions.map((rs) => {
      const extra = enrichedBySlug.get(rs.slug);
      if (extra) {
        return { ...extra, ...rs, branch: rs.branch ?? extra.branch };
      }
      return {
        ...rs,
        project: rs.path.split('/').pop() ?? rs.path,
        worktree: rs.slug,
        branch: rs.branch ?? '',
        titlePl: rs.slug,
        titleEn: rs.slug,
        model: rs.agent,
        agePl: '',
        ageEn: '',
        tabIndex: 0,
      };
    });

    const previewEntries = await Promise.all(
      mergedSessions.slice(0, 20).map(
        // A preview the desktop refuses (terminal access off for this phone) must not blank the list.
        async (s) => [s.slug, await transport.readLines(s.slug, 2).catch(() => '')] as const
      )
    );
    const previewMap: Record<string, string> = {};
    for (const [slug, text] of previewEntries) {
      previewMap[slug] = text;
    }

    setMeta(m);
    setRawSessions(fetchedSessions);
    setSessions(mergedSessions);
    setDeskInfo(deskInfoRes?.info ?? null);
    setDeskLatencyMs(deskInfoRes?.latencyMs ?? null);
    setDeskConnected(deskInfoRes !== null);
    setPreviewsBySlug(previewMap);
    setPendingRequests((prev) => (samePermissions(prev, perms) ? prev : perms));
    setDevices(devs);
    if (settings) setRemoteSettings(settings);
    setTermLog(m.termSeed);
    setDiffFiles(m.initialFiles);
  }, [markAccess, notify, transport]);
  const loadRef = useRef(loadTransportData);
  loadRef.current = loadTransportData;

  const refreshPermissions = useCallback(async () => {
    try {
      const perms = await transport.listPermissions();
      setPendingRequests((prev) => (samePermissions(prev, perms) ? prev : perms));
    } catch {
      // Keep existing pending requests on transient transport errors.
    }
  }, [transport]);

  useEffect(() => {
    loadTransportData().catch(() => {});
  }, [loadTransportData]);

  // Refresh only while visible, without overlapping reads or fetching every terminal preview.
  useEffect(() => {
    if (transport.kind !== 'iroh' || appState !== 'active') return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const [sessionResult, infoResult] = await Promise.allSettled([transport.listSessions(), transport.getDeskInfo()]);
        if (!active) return;
        const info = infoResult.status === 'fulfilled' ? infoResult.value : null;
        setDeskConnected(info !== null);
        setDeskInfo(info?.info ?? null);
        setDeskLatencyMs(info?.latencyMs ?? null);
        if (sessionResult.status === 'fulfilled') {
          const node = 'host' in transport ? (transport as {host?: {node:string} | null}).host?.node : undefined;
          const metadata = liveMetadata(sessionResult.value, info?.info ?? null, node ?? 'unpaired');
          setRawSessions(sessionResult.value);
          setSessions(metadata.enrichedSessions);
          setMeta(metadata);
        }
      } finally { busy = false; }
    };
    const timer = setInterval(() => { void refresh(); }, 10000);
    return () => { active = false; clearInterval(timer); };
  }, [appState, transport]);

  // Register the local notification category once at start (and update if locale changes).
  useEffect(() => {
    if (categoryLocaleRef.current === locale) return;
    categoryLocaleRef.current = locale;
    registerApprovalNotificationCategory({
      reject: t.notifActionReject,
      channelName: t.notifChannelName,
    }).catch(() => {});
  }, [locale, t.notifActionReject, t.notifChannelName]);

  useEffect(() => {
    pendingRequestsRef.current = pendingRequests;
  }, [pendingRequests]);

  // Same authenticated connection and cadence as approvals. Keep the two
  // requests independent: a paired phone need not have terminal access.
  const replySettings = useRef({ approvalNotificationsEnabled, notify, t });
  replySettings.current = { approvalNotificationsEnabled, notify, t };

  // Track foreground/background transitions and poll DeskTransport for permission changes.
  useEffect(() => {
    let active = true;
    let fetchingReplies = false;
    const hostKey =
      transport.kind === 'iroh' && 'host' in transport
        ? ((transport as { host?: { node?: string } | null }).host?.node ?? 'default')
        : 'default';
    const hydrated = transport.botReplies
      ? loadBotReplyState(hostKey).then((state) => {
          if (!active) return;
          lastReply.current = state.lastAck;
          botRepliesRef.current = state.replies;
          setBotReplies(state.replies);
        })
      : Promise.resolve();
    const pollReplies = async () => {
      if (!transport.botReplies || fetchingReplies) return;
      fetchingReplies = true;
      try {
        await hydrated;
        if (!active) return;
        const batch = await transport.botReplies(lastReply.current);
        if (!active || !batch.length) return;
        const result = await persistBotReplies(hostKey, botRepliesRef.current, batch);
        if (!active) return;
        if (result.stored !== botRepliesRef.current) {
          botRepliesRef.current = result.stored;
          setBotReplies(result.stored);
        }
        if (result.lastAck !== null) {
          lastReply.current = result.lastAck;
        }
        const settings = replySettings.current;
        for (const reply of result.newlyStored) {
          const status = reply.failed ? settings.t.botRunFailed : settings.t.botRunDone;
          const title = reply.name + ' · ' + status;
          if (AppState.currentState === 'active') settings.notify(title);
          else if (settings.approvalNotificationsEnabled) {
            await presentBotReplyNotification(reply.id, title).catch(() => {});
          }
        }
      } catch {
        // Older desktops lack this request. A lost response is retried with the same ack.
      } finally {
        fetchingReplies = false;
      }
    };
    void pollReplies();
    const poll = () => {
      void pollReplies();
      if (notifStateRef.current.presentedIds.size > 0) {
        setNotifNowSec(Math.floor(Date.now() / 1000));
      }
      transport
        .listPermissions()
        .then((perms) => {
          if (!active) return;
          pendingRequestsRef.current = perms;
          setPendingRequests((prev) => (samePermissions(prev, perms) ? prev : perms));
          if (accessOffRef.current) {
            // Access was switched on at the computer: load what the first try had to skip.
            loadRef.current().catch(() => {});
          }
        })
        .catch((e) => {
          if (!active) return;
          if (e instanceof DeskRemoteError && e.code === 'forbidden') {
            pendingRequestsRef.current = [];
            setPendingRequests((prev) => (prev.length === 0 ? prev : []));
            markAccess(true);
          }
        });
    };

    const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      setAppState(nextState);
      poll();
    });
    const interval = setInterval(poll, PERMISSION_POLL_INTERVAL_MS);

    return () => {
      active = false;
      appStateSub.remove();
      clearInterval(interval);
    };
  }, [markAccess, transport]);

  const approvalSourcesBySlug = useMemo(() => {
    const map: Record<string, ApprovalRequestSource> = {};
    for (const session of sessions) {
      map[session.slug] = {
        agent: session.agent,
        project: session.project,
      };
    }
    return map;
  }, [sessions]);

  // Reconcile local notifications against pending requests and app foreground/background state.
  useEffect(() => {
    const nowSec = Math.max(notifNowSec, Math.floor(Date.now() / 1000));
    const plan = reconcileApprovalNotifications({
      requests: pendingRequests,
      state: notifStateRef.current,
      appState,
      enabled: approvalNotificationsEnabled,
      sourcesBySlug: approvalSourcesBySlug,
      fallbackBody: t.notifApprovalFallbackBody,
      redactedBody: t.notifApprovalRedactedBody,
      platform: Platform.OS,
      nowSec,
      ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
      generateNonce: generateApprovalNotificationNonce,
    });
    notifStateRef.current = plan.nextState;

    for (const id of plan.dismiss) {
      dismissApprovalNotification(id).catch(() => {});
    }
    for (const payload of plan.notify) {
      presentApprovalNotification(payload).catch(() => {});
    }
  }, [
    appState,
    approvalNotificationsEnabled,
    approvalSourcesBySlug,
    notifNowSec,
    pendingRequests,
    t.notifApprovalFallbackBody,
    t.notifApprovalRedactedBody,
  ]);

  // Messages from the transport layer (pairing result, desktop unreachable).
  useEffect(() => {
    if (deskNotice) notify(deskNotice.text);
  }, [deskNotice, notify]);

  useEffect(() => {
    authUiRef.current = {
      allowPrompt: t.notifAuthAllowPrompt,
      rejectPrompt: t.notifAuthRejectPrompt,
      failedToast: t.notifAuthFailedToast,
      notify,
    };
  }, [notify, t.notifAuthAllowPrompt, t.notifAuthFailedToast, t.notifAuthRejectPrompt]);

  const closeSheets = useCallback(() => {
    setHostSheet(false);
    setModelSheet(false);
    setPlusSheet(false);
    setMoreMenu(false);
    setBotSheetId(null);
    setApprovalSheetId(null);
  }, []);

  const navigate = useCallback(
    (
      next: ScreenId,
      options?: {
        tab?: number;
        openApproval?: boolean;
        showBanner?: boolean;
        focusPermissionId?: string;
      }
    ) => {
      stopCallTimers();
      closeSheets();
      if (next === 'polaczenie') {
        setFocusedPermissionId(null);
        setScreen('polaczenie');
        setBannerOn(false);
        setCallState('ringing');
        setCallTextMode(false);
        setCallDraft('');
        setCallSec(0);
        setCallLines([]);
        setCallMuted(false);
        setCallSpeaker(false);
        setCallApproved(false);
        if (transport.kind === 'iroh') openCallRef.current();
        return;
      }
      if (next === 'zgoda') {
        setFocusedPermissionId(options?.focusPermissionId ?? null);
      } else {
        setFocusedPermissionId(null);
      }
      if (typeof options?.tab === 'number') {
        setSesjaTab(options.tab);
        if (transport.kind === 'iroh') {
          const slug = meta?.sessionTabs[options.tab]?.slug ?? null;
          setActiveSlug(slug);
          selectedSlugRef.current = slug;
          setDraft('');
        }
      }
      if (options?.showBanner) {
        setBannerOn(true);
      }
      if (options?.openApproval) {
        setApprovalSheetId('mig');
      }
      setScreen(next);
    },
    [closeSheets, meta, stopCallTimers, transport.kind]
  );

  const callTexts = useMemo(
    () => ({
      ringChannel: t.callRingChannel,
      ringTitle: (ring: { title: string }) => ring.title,
      noPermission: t.callNoPermission,
      unreachable: t.callUnreachable,
      timeout: t.callTimeout,
    }),
    [t.callNoPermission, t.callRingChannel, t.callTimeout, t.callUnreachable]
  );
  const live = useLiveCall({
    transport,
    appActive: appState === 'active',
    speaker: callSpeaker,
    notificationsEnabled: approvalNotificationsEnabled,
    texts: callTexts,
    onDevOpen: () => navigate('polaczenie'),
  });
  openCallRef.current = live.open;
  const liveRingId = live.state.phase === 'ringing' ? (live.state.ring?.id ?? null) : null;
  const livePhase = live.state.phase;
  const liveError = live.state.error;

  // A ring from the desktop opens the call screen when the app is in front.
  useEffect(() => {
    if (liveRingId && appState === 'active' && screen !== 'polaczenie') {
      setScreen('polaczenie');
      setCallTextMode(false);
      setCallDraft('');
      setBannerOn(false);
    }
  }, [appState, liveRingId, screen]);

  // The call is over (hung up, declined, withdrawn, or it failed): leave the screen.
  useEffect(() => {
    if (!live.real || livePhase !== 'ended' || screen !== 'polaczenie') return;
    setScreen('start');
    notify(liveError ? formatString(t.callFailedToast, { error: liveError }) : t.callEndedRealToast);
  }, [live.real, livePhase, liveError, notify, screen, t.callEndedRealToast, t.callFailedToast]);

  // Handle taps on notification body (open PermissionScreen) and actions (auth + revalidate + answer).
  useEffect(() => {
    return subscribeToApprovalNotificationResponses({
      handledKeys: handledNotifResponsesRef.current,
      getPendingRequestIds: () => new Set(pendingRequestsRef.current.map((r) => r.id)),
      getExpectedNonces: () => notifStateRef.current.noncesById,
      ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
      onDecision: (decision, meta) => {
        if (decision.type === 'answer') {
          const run = async () => {
            if (decision.requiresAuth) {
              const authenticated = await authenticateForApprovalAction(
                decision.allow,
                {
                  allowPrompt: authUiRef.current.allowPrompt,
                  rejectPrompt: authUiRef.current.rejectPrompt,
                }
              );
              if (!authenticated) {
                authUiRef.current.notify(authUiRef.current.failedToast);
                navigate('zgoda', { focusPermissionId: decision.requestId });
                return;
              }
            }

            // Re-validate TTL, pending membership, and nonce after async authentication.
            const rechecked = resolveApprovalNotificationAction({
              actionIdentifier: meta.actionIdentifier,
              data: meta.data,
              defaultActionIdentifier: meta.defaultActionIdentifier,
              platform: Platform.OS,
              responseDateMs: meta.responseDateMs,
              nowSec: Math.floor(Date.now() / 1000),
              ttlSec: APPROVAL_NOTIFICATION_TTL_SEC,
              pendingRequestIds: new Set(pendingRequestsRef.current.map((r) => r.id)),
              expectedNonces: notifStateRef.current.noncesById,
            });
            if (rechecked.type === 'open') {
              navigate(
                'zgoda',
                rechecked.requestId
                  ? { focusPermissionId: rechecked.requestId }
                  : undefined
              );
              return;
            }
            if (rechecked.type !== 'answer') {
              return;
            }
            await transport.answerPermission(rechecked.requestId, rechecked.allow);
            dismissApprovalNotification(rechecked.requestId).catch(() => {});
            notifStateRef.current = markApprovalNotificationDismissed(
              notifStateRef.current,
              rechecked.requestId
            );
            setFocusedPermissionId((prev) =>
              prev === rechecked.requestId ? null : prev
            );
            await refreshPermissions();
          };
          run().catch(() => {});
          return;
        }
        if (decision.type === 'open') {
          navigate(
            'zgoda',
            decision.requestId ? { focusPermissionId: decision.requestId } : undefined
          );
        }
      },
    });
  }, [navigate, refreshPermissions, transport]);

  // Hardware back support on Android
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (hostSheet || modelSheet || plusSheet || moreMenu || botSheetId || approvalSheetId) {
        closeSheets();
        return true;
      }
      if (screen !== 'start') {
        if (screen === 'zmiany') {
          navigate('sesja');
        } else {
          navigate('start');
        }
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    approvalSheetId,
    botSheetId,
    closeSheets,
    hostSheet,
    modelSheet,
    moreMenu,
    navigate,
    plusSheet,
    screen,
  ]);

  const activeHost = useMemo(() => {
    if (!meta) return null;
    return meta.hosts.find((h) => h.id === hostId) ?? meta.hosts[0];
  }, [hostId, meta]);

  const activeRoute = useMemo(() => {
    if (!activeHost) return null;
    return transport.kind === 'iroh' ? liveRoute(deskLatencyMs, deskConnected) : buildRouteDisplay(activeHost, netMode, t);
  }, [activeHost, deskConnected, deskLatencyMs, netMode, t, transport.kind]);

  const irohHome = useMemo(
    () =>
      transport.kind === 'iroh'
        ? mapIrohHomeCards({
            deskInfo,
            latencyMs: deskLatencyMs,
            connected: deskConnected,
            sessions: rawSessions,
            t,
          })
        : null,
    [deskConnected, deskInfo, deskLatencyMs, rawSessions, t, transport.kind]
  );

  const handleSwitchNet = useCallback(
    (next: NetMode) => {
      if (netMode === next) return;
      setNetMode(next);
      notify(next === 'internet' ? t.netChangedInternet : t.netChangedLan);
    },
    [netMode, notify, t.netChangedInternet, t.netChangedLan]
  );

  const handleAnswerPermission = useCallback(
    async (id: string, allow: boolean, fromSheet = false) => {
      if (allow && transport.kind === 'iroh') {
        // What is approved must be what is shown: never an unknown, stale or detail-less request.
        const req = pendingRequestsRef.current.find((r) => r.id === id);
        const blockedBy = req ? approvalBlock(req, Math.floor(Date.now() / 1000)) : null;
        if (!req || blockedBy) {
          notify(
            !req
              ? t.approvalStale
              : blockedBy === 'truncated'
                ? t.approvalTruncated
                : t.approvalDetailsMissing
          );
          return;
        }
      }
      await transport.answerPermission(id, allow);
      dismissApprovalNotification(id).catch(() => {});
      notifStateRef.current = markApprovalNotificationDismissed(
        notifStateRef.current,
        id
      );
      setFocusedPermissionId((prev) => (prev === id ? null : prev));
      const updated = await transport.listPermissions();
      setPendingRequests((prev) => (samePermissions(prev, updated) ? prev : updated));
      if (fromSheet) {
        setApprovalSheetId(null);
        setBannerOn(false);
        notify(allow ? t.approvalSheetOk : t.approvalSheetNo);
        return;
      }
      if (transport.kind === 'iroh') {
        notify(allow ? t.approvalSheetOk : t.approvalSheetNo);
      } else if (id === 'mig') {
        notify(allow ? t.approvalMigOk : t.approvalMigNo);
      } else {
        notify(allow ? t.approvalPrOk : t.approvalPrNo);
      }
    },
    [
      notify,
      t.approvalDetailsMissing,
      t.approvalTruncated,
      t.approvalStale,
      t.approvalMigNo,
      t.approvalMigOk,
      t.approvalPrNo,
      t.approvalPrOk,
      t.approvalSheetNo,
      t.approvalSheetOk,
      transport,
    ]
  );

  const handleToggleApprovalNotifications = useCallback(async () => {
    if (togglingNotifsRef.current) return;
    if (approvalNotificationsEnabled) {
      setApprovalNotificationsEnabled(false);
      dismissAllApprovalNotifications().catch(() => {});
      return;
    }
    togglingNotifsRef.current = true;
    try {
      const granted = await requestApprovalNotificationPermission();
      if (granted) {
        setApprovalNotificationsEnabled(true);
      } else {
        setApprovalNotificationsEnabled(false);
        notify(t.settingsApprovalNotifsDenied);
      }
    } finally {
      togglingNotifsRef.current = false;
    }
  }, [approvalNotificationsEnabled, notify, t.settingsApprovalNotifsDenied]);

  const handlePairQr = useCallback(async () => {
    const preview = await transport.getPairingPreview();
    await transport.pair(preview.payload, platformStyle === 'android' ? 'Android' : 'iPhone');
    const devs = await transport.getDevices();
    setDevices(devs);
    setPairDone(true);
    notify(t.pairToastQr);
  }, [notify, platformStyle, t.pairToastQr, transport]);

  const handleSubmitPairCode = useCallback(async () => {
    if (onPairLink) {
      await onPairLink(pairCode.trim());
      return;
    }
    if (transport.kind === 'iroh') {
      notify(realText.pairUnsupported);
      return;
    }
    if (pairCode.length < 6) {
      notify(t.pairManualNeed6);
      return;
    }
    await transport.pair(pairCode, platformStyle === 'android' ? 'Android' : 'iPhone');
    const devs = await transport.getDevices();
    setDevices(devs);
    setPairDone(true);
    notify(t.pairToastCode);
  }, [notify, onPairLink, pairCode, platformStyle, realText.pairUnsupported, t.pairManualNeed6, t.pairToastCode, transport]);

  const handleScanPairCode = useCallback(async (code: string) => {
    if (onPairLink) await onPairLink(code);
    else notify(realText.pairUnsupported);
  }, [notify, onPairLink, realText.pairUnsupported]);

  const handleToggleTunnel = useCallback(() => {
    if (transport.kind === 'iroh') {
      void transport.getDeskInfo().then(result => {
        setDeskConnected(true); setTunnelOn(true); setTunnelStep(0);
        notify("iroh: " + result.latencyMs + " ms");
      }).catch(() => { setDeskConnected(false); setTunnelOn(false); setTunnelStep(0); notify("Brak połączenia z komputerem."); });
      return;
    }
    if (tunnelOn) {
      setTunnelOn(false);
      setTunnelStep(0);
      notify(t.pairTunnelOff);
      return;
    }
    if (reducedMotion) {
      setTunnelOn(true);
      setTunnelStep(3);
      notify(t.pairTunnelReady);
      return;
    }
    setTunnelOn(true);
    setTunnelStep(1);
    scheduleTimeout(() => {
      setTunnelStep(2);
    }, 650);
    scheduleTimeout(() => {
      setTunnelStep(3);
      notify(t.pairTunnelReady);
    }, 1300);
  }, [notify, reducedMotion, scheduleTimeout, t.pairTunnelOff, t.pairTunnelReady, tunnelOn, transport]);

  const handleSendMsg = useCallback(() => {
    const isCodex = sesjaTab === 1;
    const setList = isCodex ? setCodexMsgs : setClaudeMsgs;
    if (transport.kind === 'iroh') {
      // A real desktop: the session the user opened, the user's own words, the real outcome.
      const text = draft.trim();
      if (!text || listening || sendingRef.current) return;
      if (!activeSlug || !sessions.some(s => s.slug === activeSlug)) {
        notify(t.sessionNoneToast);
        return;
      }
      sendingRef.current = true;
      setLiveSending(true);
      transport
        .sendText(activeSlug, text)
        .then(() => {
          if (selectedSlugRef.current !== activeSlug) return;
          liveOutput.refresh();
          setDraft((prev) => (prev === draft ? '' : prev));
          setList((prev) => [
            ...prev,
            {
              id: `u-${msgCounterRef.current++}`,
              role: 'user',
              text,
              time: clockNow(),
              streaming: false,
              done: true,
            },
          ]);
        })
        .catch((e) => {
          notify(formatString(t.sendFailedToast, { error: e instanceof Error ? e.message : String(e) }));
        })
        .finally(() => { sendingRef.current = false; setLiveSending(false); });
      return;
    }
    const targetSlug = isCodex ? 'acme-crm-webhook-retry-codex' : 'acme-crm-webhook-retry-claude';

    if (replying) {
      if (streamTickRef.current) {
        clearInterval(streamTickRef.current);
        streamTickRef.current = null;
      }
      setReplying(false);
      setList((prev) =>
        prev.map((m) =>
          m.streaming
            ? { ...m, streaming: false, done: true, text: m.text || t.stoppedReply }
            : m
        )
      );
      return;
    }

    const text = draft.trim();
    if (!text || listening) return;

    transport.sendText(targetSlug, text).catch(() => {});

    const now = clockNow();
    const answer = replyFor(text, sesjaTab, isEn);
    const userId = `u-${msgCounterRef.current++}`;
    const agentId = `a-${msgCounterRef.current++}`;

    const userMsg: ChatMessage = {
      id: userId,
      role: 'user',
      text,
      time: now,
      streaming: false,
      done: true,
    };
    const agentMsg: ChatMessage = {
      id: agentId,
      role: 'agent',
      text: reducedMotion ? answer : '',
      time: now,
      streaming: !reducedMotion,
      done: reducedMotion,
    };

    setDraft('');
    setReplying(!reducedMotion);
    setList((prev) => [...prev, userMsg, agentMsg]);

    if (reducedMotion) return;

    const words = answer.split(' ');
    let idx = 0;
    if (streamTickRef.current) clearInterval(streamTickRef.current);
    streamTickRef.current = setInterval(() => {
      idx += 1;
      const still = idx < words.length;
      const body = words.slice(0, idx).join(' ');
      setReplying(still);
      setList((prev) =>
        prev.map((m) =>
          m.id === agentId ? { ...m, text: body, streaming: still, done: !still } : m
        )
      );
      if (!still && streamTickRef.current) {
        clearInterval(streamTickRef.current);
        streamTickRef.current = null;
      }
    }, 55);
  }, [
    activeSlug,
    draft,
    isEn,
    listening,
    notify,
    reducedMotion,
    replying,
    sesjaTab,
    sessions,
    t.sendFailedToast,
    t.sessionNoneToast,
    t.stoppedReply,
    liveOutput.refresh,
    transport,
  ]);

  const handleToggleDictate = useCallback(() => {
    if (transport.kind === 'iroh') { void dictation.toggle(); return; }
    if (listening) {
      if (dictateTimerRef.current) {
        clearTimeout(dictateTimerRef.current);
        dictateTimerRef.current = null;
      }
      setListening(false);
      return;
    }
    const snippet = t.dictateSnippet;
    if (reducedMotion) {
      setDraft((prev) => `${prev.trimEnd()} ${snippet}`.trimStart());
      return;
    }
    setListening(true);
    dictateTimerRef.current = setTimeout(() => {
      dictateTimerRef.current = null;
      setListening(false);
      setDraft((prev) => `${prev.trimEnd()} ${snippet}`.trimStart());
    }, 1500);
  }, [dictation.toggle, listening, reducedMotion, t.dictateSnippet, transport.kind]);

  const handleSubmitTerm = useCallback(() => {
    const raw = termInput.trim();
    if (!raw) return;
    if (raw === 'clear') {
      setTermLog([]);
      setTermInput('');
      setTermCtrl(false);
      setTermHistIdx(-1);
      return;
    }

    const baseId = `tl-${msgCounterRef.current++}`;
    const add: TermLine[] = [{ id: `${baseId}-c`, kind: 'cmd', text: `$ ${raw}` }];

    if (transport.kind === 'iroh') {
      // Typed into the session that is open, with nothing invented about what it printed.
      if (!activeSlug) {
        notify(t.sessionNoneToast);
        return;
      }
      transport
        .sendText(activeSlug, raw)
        .then(() => {
          setTermLog((prev) => [...prev, ...add]);
          setTermInput('');
          setTermCtrl(false);
          setTermHistIdx(-1);
        })
        .catch((e) => {
          notify(formatString(t.sendFailedToast, { error: e instanceof Error ? e.message : String(e) }));
        });
      return;
    }

    transport.sendText('acme-crm-webhook-retry-shell', raw).catch(() => {});

    if (raw === 'ls') {
      add.push({
        id: `${baseId}-o`,
        kind: 'out',
        text: 'src/  tests/  CHANGELOG.md  package.json  pnpm-lock.yaml',
      });
    } else if (raw === 'pwd') {
      add.push({ id: `${baseId}-o`, kind: 'out', text: '~/Documents/projects/acme-crm' });
    } else if (raw === 'whoami') {
      add.push({ id: `${baseId}-o`, kind: 'out', text: 'adam' });
    } else if (raw === 'git status') {
      add.push({ id: `${baseId}-1`, kind: 'muted', text: 'On branch fix/webhook-retry' });
      add.push({ id: `${baseId}-2`, kind: 'ok', text: 'modified: src/webhooks/queue.ts' });
      add.push({ id: `${baseId}-3`, kind: 'ok', text: 'modified: tests/queue.test.ts' });
      add.push({ id: `${baseId}-4`, kind: 'out', text: 'modified: CHANGELOG.md' });
    } else if (raw === 'pnpm test') {
      add.push({ id: `${baseId}-1`, kind: 'muted', text: 'vitest run tests/queue.test.ts' });
      add.push({ id: `${baseId}-2`, kind: 'ok', text: '11 passed (11) · 420 ms' });
    } else if (raw === 'help') {
      add.push({ id: `${baseId}-1`, kind: 'muted', text: t.termHelp });
    } else {
      add.push({
        id: `${baseId}-1`,
        kind: 'out',
        text: `${t.termExecutedPrefix}${raw}${t.termExecutedSuffix}`,
      });
    }

    setTermLog((prev) => [...prev, ...add]);
    setTermInput('');
    setTermCtrl(false);
    setTermHistIdx(-1);
  }, [
    activeSlug,
    notify,
    t.sendFailedToast,
    t.sessionNoneToast,
    t.termExecutedPrefix,
    t.termExecutedSuffix,
    t.termHelp,
    termInput,
    transport,
  ]);

  const handlePressTermKey = useCallback(
    (label: string) => {
      const history = meta?.termHistory ?? ['pnpm dev', 'git status', 'pnpm test'];
      if (label === 'Ctrl') {
        setTermCtrl((prev) => !prev);
      } else if (label === 'Esc') {
        setTermCtrl(false);
        setTermInput('');
      } else if (label === 'Tab') {
        setTermInput((prev) => (prev ? `${prev}src/webhooks/` : 'pnpm test'));
      } else if (label === '↑') {
        const nextIdx = Math.min(history.length - 1, termHistIdx + 1);
        setTermHistIdx(nextIdx);
        setTermInput(history[nextIdx]);
      } else if (label === '↓') {
        const nextIdx = Math.max(-1, termHistIdx - 1);
        setTermHistIdx(nextIdx);
        setTermInput(nextIdx >= 0 ? history[nextIdx] : '');
      } else if (label === '←' || label === '→') {
        notify(formatString(t.tmuxKeyToast, { k: label }));
      } else {
        setTermInput((prev) => `${prev}${label}`);
      }
    },
    [meta?.termHistory, notify, t.tmuxKeyToast, termHistIdx]
  );

  const handleCommit = useCallback(() => {
    if (transport.kind === 'iroh') { notify(realText.git); return; }
    const stagedCount = diffFiles.filter((f) => f.staged).length;
    if (stagedCount === 0) {
      notify(t.needOneFile);
      return;
    }
    if (!commitMsg.trim()) {
      notify(t.needCommitMsg);
      return;
    }
    const word = stagedCount === 1 ? t.fileOne : t.fileFew;
    setGitStage('committed');
    notify(formatString(t.commitToast, { n: stagedCount, word }));
  }, [commitMsg, diffFiles, notify, t.commitToast, t.fileFew, t.fileOne, t.needCommitMsg, t.needOneFile, transport.kind, realText.git]);

  const handlePush = useCallback(() => {
    if (transport.kind === 'iroh') { notify(realText.git); return; }
    if (gitStage !== 'committed') return;
    if (reducedMotion) {
      setGitStage('pushed');
      setPushPct(100);
      notify(t.pushToast);
      return;
    }
    setGitStage('pushing');
    setPushPct(12);
    if (pushTickRef.current) clearInterval(pushTickRef.current);
    pushTickRef.current = setInterval(() => {
      setPushPct((prev) => {
        const next = Math.min(100, prev + 22);
        if (next >= 100) {
          if (pushTickRef.current) {
            clearInterval(pushTickRef.current);
            pushTickRef.current = null;
          }
          setGitStage('pushed');
          notify(t.pushToast);
        }
        return next;
      });
    }, 240);
  }, [gitStage, notify, reducedMotion, t.pushToast, transport.kind, realText.git]);

  const handleAnswerCall = useCallback(() => {
    stopCallTimers();
    const script = isEn ? (meta?.callScriptEn ?? []) : (meta?.callScriptPl ?? []);
    if (reducedMotion) {
      setCallState('live');
      setCallSec(8);
      setCallLines(
        script.map((text, idx) => ({ id: `cs-${idx}`, who: 'a', text }))
      );
      return;
    }
    setCallState('live');
    setCallSec(0);
    setCallLines([]);
    callTickRef.current = setInterval(() => {
      setCallSec((sec) => sec + 1);
    }, 1000);
    script.forEach((text, i) => {
      scheduleTimeout(() => {
        setCallLines((prev) => [
          ...prev,
          { id: `cs-${msgCounterRef.current++}`, who: 'a', text },
        ]);
      }, 600 + i * 2500);
    });
  }, [isEn, meta?.callScriptEn, meta?.callScriptPl, reducedMotion, scheduleTimeout, stopCallTimers]);

  const handleApproveVoice = useCallback(() => {
    setCallApproved(true);
    // The scripted call is a demo: it never answers a real request.
    if (transport.kind === 'mock') {
      transport
        .answerPermission('mig', true)
        .then(() => {
          dismissApprovalNotification('mig').catch(() => {});
          notifStateRef.current = markApprovalNotificationDismissed(
            notifStateRef.current,
            'mig'
          );
          setFocusedPermissionId((prev) => (prev === 'mig' ? null : prev));
          refreshPermissions().catch(() => {});
        })
        .catch(() => {});
    }

    setCallLines((prev) => [
      ...prev,
      { id: `cu-${msgCounterRef.current++}`, who: 'u', text: t.callVoiceUserLine },
    ]);

    const respond = () => {
      setCallLines((prev) => [
        ...prev,
        { id: `ca-${msgCounterRef.current++}`, who: 'a', text: t.callVoiceAgentAck },
      ]);
      notify(t.callVoiceApprovedToast);
    };

    if (reducedMotion) {
      respond();
    } else {
      scheduleTimeout(respond, 1100);
    }
  }, [
    notify,
    reducedMotion,
    refreshPermissions,
    scheduleTimeout,
    t.callVoiceAgentAck,
    t.callVoiceApprovedToast,
    t.callVoiceUserLine,
    transport,
  ]);

  const noticeNavigation = useRef(navigate);
  noticeNavigation.current = navigate;
  useEffect(() => {
    // A notice only opens the inbox; it never answers or picks an approval.
    const open = (url: string | null | undefined) => { if (url === 'desk://notifications') noticeNavigation.current('powiadomienia'); };
    void Linking.getInitialURL().then(open).catch(() => {});
    const listener = Linking.addEventListener('url', ({url})=>open(url));
    return () => listener.remove();
  }, []);

  const handleOpenNotification = useCallback(
    (item: NotificationItem) => {
      setReadIds((prev) => ({ ...prev, [item.id]: true }));
      if (item.target === 'codex') {
        navigate('sesja', { tab: 1 });
      } else if (item.target === 'zmiany') {
        navigate('zmiany');
        notify(t.openCiChangesToast);
      } else if (item.target === 'zgoda') {
        navigate('sesja', { tab: 0, showBanner: true, openApproval: true });
      } else {
        navigate(item.target);
      }
    },
    [navigate, notify, t.openCiChangesToast]
  );

  const handleSaveRemoteSettings = useCallback(
    async (next: RemoteSettings) => {
      const saved = await transport.updateSettings(next);
      setRemoteSettings(saved);
      notify(t.settingsSavedToast);
    },
    [notify, t.settingsSavedToast, transport]
  );

  const handleResetDemo = useCallback(async () => {
    for (const id of notifStateRef.current.presentedIds) {
      dismissApprovalNotification(id).catch(() => {});
    }
    notifStateRef.current = createEmptyApprovalNotificationState();
    setFocusedPermissionId(null);
    await transport.resetDemoState();
    setReadIds({});
    setClaudeMsgs([]);
    setCodexMsgs([]);
    setPairDone(false);
    setPairCode('');
    setPairManualOpen(false);
    setTunnelOn(false);
    setTunnelStep(0);
    setGitStage('edit');
    setPushPct(0);
    setBannerOn(false);
    closeSheets();
    await loadTransportData();
    notify(t.settingsResetToast);
  }, [closeSheets, loadTransportData, notify, t.settingsResetToast, transport]);

  if (!meta || !activeHost || !activeRoute) {
    return (
      <View style={[styles.loading, { backgroundColor: theme.canvas }]}>
        <StatusBar style={theme.isLight ? 'dark' : 'light'} />
        <ActivityIndicator color={theme.fgMuted} />
      </View>
    );
  }

  const notifications = transport.kind === 'iroh' ? [...ntfy.items.map((item): NotificationItem => {
    const when=new Date(item.time*1000), text=genericMessage(item.kind);
    return {id:'ntfy:'+item.id,av:'bot-fix',tone:'muted',target:'start',group:notificationDay(when),titlePl:'Desk',titleEn:'Desk',descPl:text,descEn:text,timePl:when.toLocaleTimeString(),timeEn:when.toLocaleTimeString()};
  }), ...botReplies.map((reply): NotificationItem => {
    const when = new Date(reply.ts * 1000);
    const group = notificationDay(when);
    const time = (group === 'other' ? when.toLocaleDateString(isEn ? 'en-GB' : 'pl-PL') + ' ' : '') + String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0');
    const status = reply.failed ? t.botRunFailed : t.botRunDone;
    const title = reply.name + ' · ' + status;
    return {
      id: reply.id, av: 'bot-fix', tone: reply.failed ? 'rose' : 'emerald', target: 'start',
      group,
      titlePl: title, titleEn: title, timePl: time, timeEn: time,
      descPl: reply.summary, descEn: reply.summary,
    };
  })] : meta.notifications;
  const unreadCount = notifications.filter((n) => !readIds[n.id]).length;
  const activeModel = meta.models[modelIdx] ?? meta.models[0];
  const activeBot: BotCard | null =
    meta.bots.find((b) => b.id === botSheetId) ?? null;
  const isReal = transport.kind === 'iroh';
  const nowSec = Math.floor(Date.now() / 1000);
  // A real desktop's request is shown as it is. The demo cards (and their fallback to the
  // staging migration) belong to the demo transport only.
  const approvalMeta =
    approvalSheetId && !isReal
      ? (meta.permissionMeta[approvalSheetId] ?? meta.permissionMeta.mig ?? null)
      : null;
  const realRequest =
    approvalSheetId && isReal ? pendingRequests.find((r) => r.id === approvalSheetId) : undefined;
  const realApproval = realRequest
    ? {
        slug: realRequest.slug,
        view: describePermission(realRequest),
        block: approvalBlock(realRequest, nowSec),
      }
    : null;
  const approvalBlocked: Record<string, ApprovalBlock> = {};
  if (isReal) {
    for (const r of pendingRequests) {
      const block = approvalBlock(r, nowSec);
      if (block) approvalBlocked[r.id] = block;
    }
  }
  const callScript = isEn ? meta.callScriptEn : meta.callScriptPl;

  const toastPos =
    screen === 'sesja' ? 'high' : screen === 'start' ? 'mid' : 'low';
  const showBanner =
    !isReal && bannerOn &&
    !approvalSheetId &&
    screen !== 'polaczenie' &&
    screen !== 'parowanie';

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <StatusBar style={theme.isLight ? 'dark' : 'light'} />

      <View style={styles.screenArea}>
        {screen === 'parowanie' && (
          <PairingScreen
            real={isReal || !!onPairLink}
            pairDone={pairDone}
            pairManualOpen={pairManualOpen}
            pairCode={pairCode}
            tunnelOn={tunnelOn}
            tunnelStep={tunnelStep}
            route={activeRoute}
            onBack={() => navigate('start')}
            onResetPair={() => {
              setPairDone(false);
              setPairCode('');
              setPairManualOpen(false);
            }}
            onSimulateScan={handlePairQr}
            onToggleManual={() => setPairManualOpen((prev) => !prev)}
            onChangeCode={(raw) =>
              setPairCode(isReal || onPairLink ? raw : raw.replace(/\D/g, '').slice(0, 6))
            }
            onSubmitCode={handleSubmitPairCode}
            onScanCode={handleScanPairCode}
            onToggleTunnel={handleToggleTunnel}
            onGoStart={() => navigate('start')}
            onGoSession={() => navigate('sesja', { tab: 0 })}
          />
        )}

        {screen === 'start' && (
          <StartScreen
            real={isReal}
            activeHost={activeHost}
            route={activeRoute}
            unreadCount={unreadCount}
            homeStats={irohHome ? irohHome.stats : meta.homeStats}
            computerCard={irohHome?.computer}
            resumeCard={irohHome?.resume}
            pendingRequests={pendingRequests}
            permissionMeta={meta.permissionMeta}
            approvalBlocked={approvalBlocked}
            accessOff={accessOff}
            usageRows={meta.usageRows}
            projects={meta.projects}
            bots={meta.bots}
            onOpenNotifications={() => navigate('powiadomienia')}
            onOpenSettings={() => navigate('ustawienia')}
            onOpenHostSheet={() => {
              closeSheets();
              setHostSheet(true);
            }}
            onResumeSession={() =>
              transport.kind === 'iroh' ? navigate('sesje') : navigate('sesja', { tab: 0 })
            }
            onOpenSession={(tab) => navigate('sesja', { tab })}
            onOpenAllSessions={() => navigate('sesje')}
            onOpenPairing={() => navigate('parowanie')}
            onNewWorktree={() => notify(isReal ? realText.unavailable : t.newWorktreeToast)}
            onRefreshUsage={() => notify(isReal ? realText.usage : t.usageRefreshed)}
            onApprovePermission={(id) => {
              // The card shows a headline only: approving happens on the sheet with the full input.
              closeSheets();
              setApprovalSheetId(id);
            }}
            onRejectPermission={(id) => {
              handleAnswerPermission(id, false, false).catch(e => notify(e instanceof Error ? e.message : String(e)));
            }}
            onInspectPermission={(id) => {
              closeSheets();
              setApprovalSheetId(id);
            }}
            onOpenBot={(bot) => {
              closeSheets();
              setBotSheetId(bot.id);
            }}
          />
        )}

        {screen === 'sesje' && (
          <SessionsScreen
            sessions={sessions}
            previewsBySlug={previewsBySlug}
            onBack={() => navigate('start')}
            onOpenSession={(session) => {
              setActiveSlug(session.slug);
              navigate('sesja', { tab: session.tabIndex });
            }}
          />
        )}

        {screen === 'sesja' && (
          <SessionScreen
            liveSession={isReal ? {
              title: activeSlug ?? realText.session, ...liveOutput, dictation,
              selected: !!activeSlug && sessions.some(s => s.slug === activeSlug), sending: liveSending,
            } : undefined}
            tabs={meta.sessionTabs}
            activeTab={isReal ? meta.sessionTabs.findIndex(s => s.slug === activeSlug) : sesjaTab}
            onSelectTab={(tab) => navigate('sesja', { tab })}
            onNewTab={() => notify(isReal ? realText.unavailable : t.newTabToast)}
            activeHost={activeHost}
            route={activeRoute}
            onBack={() => navigate('start')}
            onOpenHostSheet={() => {
              closeSheets();
              setHostSheet(true);
            }}
            onOpenChanges={() => navigate('zmiany')}
            onOpenMore={() => {
              closeSheets();
              setMoreMenu(true);
            }}
            workedOpen={workedOpen}
            workedTools={meta.workedTools}
            onToggleWorked={() => setWorkedOpen((prev) => !prev)}
            claudeMsgs={claudeMsgs}
            codexMsgs={codexMsgs}
            draft={draft}
            onChangeDraft={setDraft}
            replying={replying}
            listening={listening}
            activeModelName={activeModel?.name ?? ''}
            permId={permId}
            onOpenPlus={() => {
              closeSheets();
              setPlusSheet(true);
            }}
            onOpenModel={() => {
              closeSheets();
              setModelSheet(true);
            }}
            onToggleDictate={handleToggleDictate}
            onSend={handleSendMsg}
            termLog={termLog}
            termInput={termInput}
            termCtrl={termCtrl}
            onChangeTermInput={setTermInput}
            onSubmitTerm={handleSubmitTerm}
            onPressTermKey={handlePressTermKey}
            onPressLocalhost={() => notify(t.localhostToast)}
          />
        )}

        {screen === 'zmiany' && (
          <ChangesScreen
            unavailable={isReal ? realText.git : undefined}
            files={diffFiles}
            commitMsg={commitMsg}
            gitStage={gitStage}
            pushPct={pushPct}
            onBack={() => navigate('sesja')}
            onRefresh={() => notify(t.refreshGitToast)}
            onToggleAllStage={() => {
              const allStaged = diffFiles.every((f) => f.staged);
              setDiffFiles((prev) =>
                prev.map((f) => ({ ...f, staged: !allStaged }))
              );
            }}
            onToggleFileStage={(idx) => {
              setDiffFiles((prev) =>
                prev.map((f, j) => (j === idx ? { ...f, staged: !f.staged } : f))
              );
            }}
            onToggleFileOpen={(idx) => {
              setDiffFiles((prev) =>
                prev.map((f, j) => (j === idx ? { ...f, open: !f.open } : f))
              );
            }}
            onChangeCommitMsg={setCommitMsg}
            onCommit={handleCommit}
            onPush={handlePush}
            onResetGit={() => {
              if (pushTickRef.current) {
                clearInterval(pushTickRef.current);
                pushTickRef.current = null;
              }
              setGitStage('edit');
              setPushPct(0);
            }}
          />
        )}

        {screen === 'zgoda' && (
          <PermissionScreen
            requests={pendingRequests}
            permissionMeta={meta.permissionMeta}
            approvalBlocked={approvalBlocked}
            focusedRequestId={focusedPermissionId}
            onBack={() => navigate('start')}
            onApprove={(id) => {
              handleAnswerPermission(id, true, false).catch(e => notify(e instanceof Error ? e.message : String(e)));
            }}
            onReject={(id) => {
              handleAnswerPermission(id, false, false).catch(e => notify(e instanceof Error ? e.message : String(e)));
            }}
            onOpenSession={(slug) => navigate('sesja', { tab: isReal ? meta.sessionTabs.findIndex(s => s.slug === slug) : 0 })}
          />
        )}

        {screen === 'polaczenie' && (
          <CallScreen
            callState={live.real ? (livePhase === 'ringing' || livePhase === 'idle' ? 'ringing' : 'live') : callState}
            callSec={live.real ? live.state.sec : callSec}
            callLines={live.real ? live.state.lines : callLines}
            scriptLength={callScript.length}
            callMuted={live.real ? live.state.muted : callMuted}
            callSpeaker={callSpeaker}
            callApproved={callApproved}
            real={
              live.real
                ? {
                    title: live.state.ring?.title ?? t.callRealTitle,
                    // What the other side asks for is shown before it is answered.
                    subtitle: live.state.ring
                      ? [
                          live.state.ring.reason,
                          live.state.ring.project,
                          live.state.ring.initialPrompt,
                        ]
                          .filter((x): x is string => !!x && !!x.trim())
                          .join('\n')
                      : t.callRealSub,
                    liveTitle: live.state.ring?.title ?? t.callLiveAgent,
                    phase: livePhase,
                    error: live.state.error,
                    status:
                      live.state.error && livePhase !== 'ended'
                        ? live.state.error
                        : livePhase === 'connecting'
                        ? t.callConnecting
                        : livePhase === 'listening'
                          ? callTextMode
                            ? realText.callTextReady
                            : live.state.muted
                            ? t.callMuteHint
                            : t.callListening
                          : livePhase === 'thinking'
                            ? t.callThinking
                            : livePhase === 'speaking'
                              ? t.callTapToInterrupt
                              : null,
                    onBargeIn: live.bargeIn,
                    textReply: callTextMode ? {
                      value: callDraft,
                      busy: livePhase !== 'listening',
                      onChange: setCallDraft,
                      onSend: () => {
                        if (livePhase !== 'listening' || !callDraft.trim()) return;
                        live.submitText(callDraft);
                        setCallDraft('');
                      },
                    } : undefined,
                  }
                : undefined
            }
            route={activeRoute}
            onDecline={() => {
              if (live.real) {
                live.decline();
                return;
              }
              stopCallTimers();
              navigate('start');
              notify(t.callDeclinedToast);
            }}
            onReplyText={() => {
              if (live.real) {
                setCallTextMode(true);
                setCallDraft('');
                live.answer(true);
                return;
              }
              stopCallTimers();
              navigate('sesja', { tab: 0 });
            }}
            onAnswer={live.real ? () => live.answer() : handleAnswerCall}
            onToggleMute={() => (live.real ? live.toggleMute() : setCallMuted((prev) => !prev))}
            onToggleSpeaker={() => setCallSpeaker((prev) => !prev)}
            onApproveVoice={handleApproveVoice}
            onEnd={() => {
              if (live.real) {
                live.end();
                return;
              }
              stopCallTimers();
              navigate('start');
              notify(t.callEndedToast);
            }}
          />
        )}

        {screen === 'powiadomienia' && (
          <NotificationsScreen
            notifications={notifications}
            readIds={readIds}
            onBack={() => navigate('start')}
            onMarkAllRead={() => {
              const next: Record<string, boolean> = {};
              notifications.forEach((n) => {
                next[n.id] = true;
              });
              setReadIds(next);
              notify(t.allReadToast);
            }}
            onOpenNotification={handleOpenNotification}
          />
        )}

        {screen === 'ustawienia' && (
          <SettingsScreen
            ntfy={ntfy}
            real={isReal}
            activeHost={activeHost}
            route={activeRoute}
            netMode={netMode}
            devices={devices}
            remoteSettings={remoteSettings}
            approvalNotificationsEnabled={approvalNotificationsEnabled}
            onBack={() => navigate('start')}
            onSwitchNet={handleSwitchNet}
            onOpenHostSheet={() => {
              closeSheets();
              setHostSheet(true);
            }}
            onSaveRemoteSettings={(next) => {
              handleSaveRemoteSettings(next).catch(() => {});
            }}
            onToggleApprovalNotifications={() => {
              handleToggleApprovalNotifications().catch(() => {});
            }}
            onOpenPairing={() => navigate('parowanie')}
            onTriggerBanner={() => navigate('sesja', { tab: 0, showBanner: true })}
            onTriggerCall={() => navigate('polaczenie')}
            onOpenPermissions={() => navigate('zgoda')}
            onResetDemo={() => {
              handleResetDemo().catch(() => {});
            }}
          />
        )}

        {/* Top notification banner */}
        <ApprovalBanner
          visible={showBanner}
          topOffset={8}
          onPress={() => {
            closeSheets();
            setApprovalSheetId('mig');
          }}
        />

        {/* Local toast */}
        <ToastBanner
          message={notice}
          position={toastPos}
          onDismiss={() => setNotice('')}
        />
      </View>

      {/* Sheets */}
      <HostSheet
        visible={hostSheet}
        hosts={meta.hosts}
        activeHostId={isReal ? activeHost.id : hostId}
        real={isReal}
        getRoute={(h) => isReal ? activeRoute : buildRouteDisplay(h, netMode, t)}
        onSelect={(h) => {
          setHostId(h.id);
          setHostSheet(false);
          notify(formatString(t.hostSwitched, { name: h.name }));
        }}
        onClose={closeSheets}
      />

      <ModelSheet
        visible={!isReal && modelSheet}
        models={meta.models}
        modelIdx={modelIdx}
        effortIdx={effortIdx}
        permId={permId}
        permOptions={meta.permOptions}
        onPickModel={(idx) => {
          setModelIdx(idx);
          notify(formatString(t.modelToast, { name: meta.models[idx].name }));
        }}
        onPickEffort={setEffortIdx}
        onPickPerm={(id) => {
          setPermId(id);
          const found = meta.permOptions.find((p) => p.id === id);
          if (found) {
            notify(formatString(t.permToast, { name: t[found.nameKey] }));
          }
        }}
        onClose={closeSheets}
      />

      <PlusSheet
        visible={!isReal && plusSheet}
        items={meta.quickInserts}
        onPick={(token) => {
          setPlusSheet(false);
          setDraft((prev) => `${prev.trimEnd()} ${token} `.trimStart());
        }}
        onClose={closeSheets}
      />

      <MoreSheet
        realTitle={isReal ? activeSlug ?? realText.actions : undefined}
        visible={moreMenu}
        onClose={closeSheets}
        onGoChanges={() => navigate('zmiany')}
        onGoSessions={() => navigate('sesje')}
        onTriggerBanner={() => {
          closeSheets();
          setBannerOn(true);
        }}
        onTriggerCall={() => navigate('polaczenie')}
        onGoSettings={() => navigate('ustawienia')}
        onGoStart={() => navigate('start')}
      />

      <BotSheet
        visible={!!activeBot}
        bot={activeBot}
        onOpenSession={() => navigate('sesja', { tab: 0 })}
        onClose={closeSheets}
      />

      <ApprovalSheet
        visible={!!approvalSheetId && (!!approvalMeta || !!realApproval)}
        meta={approvalMeta}
        real={realApproval}
        onApprove={() => {
          if (realApproval?.block) return;
          const target = approvalSheetId ?? 'mig';
          handleAnswerPermission(target, true, true).catch(e => notify(e instanceof Error ? e.message : String(e)));
        }}
        onReject={() => {
          const target = approvalSheetId ?? 'mig';
          handleAnswerPermission(target, false, true).catch(e => notify(e instanceof Error ? e.message : String(e)));
        }}
        onOpenSession={() => navigate('sesja', { tab: isReal ? meta.sessionTabs.findIndex(s => s.slug === realApproval?.slug) : 0 })}
        onClose={closeSheets}
      />
    </View>
  );
}

export default function App() {
  const { transport, notice, epoch, pairFromUrl } = useDeskTransport();
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider>
        <I18nProvider>
          <DeskMobileShell key={`${transport.kind}:${epoch}`} transport={transport} deskNotice={notice} onPairLink={pairFromUrl} />
        </I18nProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  screenArea: {
    flex: 1,
    minHeight: 0,
    position: 'relative',
  },
});
