import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Platform, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import { loadCallAlerts } from '../callAlerts';
import { evaluateCallReadiness, type CallSettingTarget, type NativeCallReadiness } from '../callReadiness';
import { Button, C, Group, Icon, ICON, Row, T } from '../desk/ui';

const TEST_DELAY_SECONDS = 8;

export function CallReadinessCard({
  locale,
  noticesEnabled,
  noticesStopped,
  keepAliveRunning,
  onEnableNotices,
}: {
  locale: 'pl' | 'en';
  noticesEnabled: boolean;
  noticesStopped: boolean;
  keepAliveRunning?: boolean;
  onEnableNotices: () => void;
}) {
  const pl = locale !== 'en';
  const [native, setNative] = useState<NativeCallReadiness | null>(null);
  const [iosGranted, setIosGranted] = useState<boolean | undefined>(undefined);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [testNote, setTestNote] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const channelName = pl ? 'Połączenia od agenta' : 'Calls from the agent';

  const refresh = useCallback(async () => {
    if (Platform.OS === 'android') {
      const mod = loadCallAlerts();
      if (mod?.readiness) {
        try {
          setNative(await mod.readiness(channelName));
        } catch {
          setNative(null);
        }
      } else {
        setNative(null);
      }
    } else if (Platform.OS === 'ios') {
      try {
        const perm = await Notifications.getPermissionsAsync();
        setIosGranted(perm.status === 'granted');
      } catch {
        setIosGranted(undefined);
      }
    }
  }, [channelName]);

  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      sub.remove();
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [refresh]);

  const report = useMemo(
    () =>
      evaluateCallReadiness({
        platform: Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'web',
        locale,
        native,
        noticesEnabled,
        noticesStopped,
        keepAliveRunning,
        iosPermissionGranted: iosGranted,
      }),
    [locale, native, noticesEnabled, noticesStopped, keepAliveRunning, iosGranted]
  );

  const openTarget = useCallback(
    (target: CallSettingTarget | 'enableNotices') => {
      if (target === 'enableNotices') {
        onEnableNotices();
        return;
      }
      if (Platform.OS === 'android') {
        const mod = loadCallAlerts();
        if (mod?.openCallSetting) {
          void mod.openCallSetting(target, channelName).catch(() => void Linking.openSettings());
          return;
        }
      }
      void Linking.openSettings();
    },
    [channelName, onEnableNotices]
  );

  const stopCountdown = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setCountdown(null);
  }, []);

  const cancelTest = useCallback(() => {
    stopCountdown();
    setTestNote(null);
    void loadCallAlerts()?.cancelTestRing?.().catch(() => {});
  }, [stopCountdown]);

  const startDelayedTest = useCallback(async () => {
    stopCountdown();
    setTestNote(null);
    const title = 'Desk';
    const body = pl ? 'Próbny dzwonek z Deska.' : 'Test ring from Desk.';
    if (Platform.OS === 'android') {
      const mod = loadCallAlerts();
      if (!mod?.scheduleTestRing) {
        setTestNote(pl ? 'Próbny dzwonek wymaga pełnej aplikacji Android.' : 'Delayed test ring requires the native Android app.');
        return;
      }
      try {
        await mod.scheduleTestRing(TEST_DELAY_SECONDS, title, body, channelName);
      } catch {
        setTestNote(pl ? 'Nie udało się zaplanować próbnego dzwonka.' : 'Could not schedule the test ring.');
        return;
      }
    } else if (Platform.OS === 'ios') {
      try {
        await Notifications.scheduleNotificationAsync({
          content: {
            title,
            body,
            sound: 'default',
            interruptionLevel: 'timeSensitive',
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: TEST_DELAY_SECONDS,
          },
        });
      } catch {
        setTestNote(pl ? 'Nie udało się zaplanować próbnego powiadomienia.' : 'Could not schedule the test notification.');
        return;
      }
    }

    const endAt = Date.now() + TEST_DELAY_SECONDS * 1000;
    setCountdown(TEST_DELAY_SECONDS);
    timerRef.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      if (left <= 0) {
        stopCountdown();
        setTestNote(
          pl
            ? 'Próbny dzwonek powinien właśnie zadzwonić. Jeśli było cicho, sprawdź zablokowane pozycje wyżej.'
            : 'The test ring should be ringing now. If it was silent, review the items above.'
        );
      } else {
        setCountdown(left);
      }
    }, 300);
  }, [channelName, pl, stopCountdown]);

  const statusColor =
    report.status === 'blocked' ? C.minus : report.status === 'attention' ? C.waiting : C.done;

  return (
    <Group name={pl ? 'Czy telefon może dzwonić' : 'Can this phone ring'}>
      <View style={{ paddingVertical: 11, paddingHorizontal: 14, gap: 4 }}>
        <T bold color={statusColor}>{report.summary}</T>
      </View>
      {report.checks.map((c) => {
        const icon = c.severity === 'ok' ? ICON.done : c.severity === 'block' ? ICON.failed : ICON.warning;
        const iconColor = c.severity === 'ok' ? C.done : c.severity === 'block' ? C.minus : C.waiting;
        return (
          <Row
            key={c.id}
            left={<View style={{ width: 24, alignItems: 'center' }}><Icon d={icon} size={18} color={iconColor} /></View>}
            title={c.title}
            note={<T look="sm" muted>{c.detail}</T>}
            right={
              c.action ? (
                <Button
                  label={c.action.label}
                  onPress={() => openTarget(c.action!.target)}
                />
              ) : c.severity === 'ok' ? (
                <Icon d={ICON.check} size={16} color={C.done} />
              ) : null
            }
          />
        );
      })}
      <View style={{ paddingVertical: 12, paddingHorizontal: 14, gap: 8 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {countdown !== null ? (
            <Button
              kind="bad"
              label={pl ? `Anuluj (${countdown} s)` : `Cancel (${countdown} s)`}
              onPress={cancelTest}
            />
          ) : (
            <Button
              kind="main"
              label={pl ? `Zadzwoń na próbę (za ${TEST_DELAY_SECONDS} s)` : `Test ring (in ${TEST_DELAY_SECONDS} s)`}
              onPress={() => { void startDelayedTest(); }}
            />
          )}
          <Button
            label={pl ? 'Odśwież stan' : 'Refresh'}
            onPress={() => { void refresh(); }}
          />
        </View>
        {countdown !== null ? (
          <T look="sm" color={C.waiting}>
            {pl
              ? `Dzwonek za ${countdown} s — zablokuj teraz telefon, żeby sprawdzić prawdziwy dzwonek na ekranie blokady.`
              : `Ringing in ${countdown} s — lock your phone now to test a real lock-screen ring.`}
          </T>
        ) : testNote ? (
          <T look="sm" muted>{testNote}</T>
        ) : (
          <T look="sm" muted>
            {pl
              ? 'Po kliknięciu masz 8 sekund, żeby zablokować ekran i sprawdzić, czy dzwonek słychać i widać.'
              : 'After tapping, you have 8 seconds to lock your screen and verify you hear and see the ring.'}
          </T>
        )}
      </View>
    </Group>
  );
}
