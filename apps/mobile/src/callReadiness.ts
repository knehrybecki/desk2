export type CallSettingTarget =
  | 'notifications'
  | 'callChannel'
  | 'fullScreen'
  | 'battery'
  | 'dnd'
  | 'autostart'
  | 'lockscreen'
  | 'app';

export interface NativeCallReadiness {
  available: boolean;
  platform?: 'android' | 'ios';
  sdkInt?: number;
  manufacturer?: string;
  brand?: string;
  xiaomi?: boolean;
  notifications?: boolean;
  callChannelImportance?: number;
  callChannelOk?: boolean;
  callChannelSilent?: boolean;
  fullScreen?: boolean;
  batteryUnrestricted?: boolean;
  dndOn?: boolean;
  dndBypass?: boolean;
  ringerMode?: 'normal' | 'vibrate' | 'silent';
}

export interface CallReadinessInput {
  platform: 'android' | 'ios' | 'web';
  locale: 'pl' | 'en';
  native: NativeCallReadiness | null;
  noticesEnabled: boolean;
  noticesStopped: boolean;
  keepAliveRunning?: boolean;
  iosPermissionGranted?: boolean;
}

export type ReadinessStatus = 'ready' | 'attention' | 'blocked';
export type CheckSeverity = 'ok' | 'warn' | 'block';

export interface ReadinessCheck {
  id:
    | 'appNotices'
    | 'notifications'
    | 'callChannel'
    | 'fullScreen'
    | 'battery'
    | 'dnd'
    | 'ringer'
    | 'xiaomiAutostart'
    | 'xiaomiLockscreen'
    | 'iosVoip';
  severity: CheckSeverity;
  title: string;
  detail: string;
  action?: {
    label: string;
    target: CallSettingTarget | 'enableNotices';
  };
}

export interface CallReadinessReport {
  status: ReadinessStatus;
  summary: string;
  checks: ReadinessCheck[];
}

export function evaluateCallReadiness(input: CallReadinessInput): CallReadinessReport {
  const pl = input.locale !== 'en';
  const checks: ReadinessCheck[] = [];

  if (input.platform === 'ios') {
    if (!input.noticesEnabled) {
      checks.push({
        id: 'appNotices',
        severity: 'block',
        title: pl ? 'Powiadomienia w Desku' : 'Notifications in Desk',
        detail: pl ? 'Wyłączone w opcjach aplikacji.' : 'Switched off in app settings.',
        action: { label: pl ? 'Włącz' : 'Turn on', target: 'enableNotices' },
      });
    } else if (input.iosPermissionGranted === false) {
      checks.push({
        id: 'notifications',
        severity: 'block',
        title: pl ? 'Zgoda na powiadomienia (iOS)' : 'iOS notification permission',
        detail: pl ? 'Zablokowane w ustawieniach iPhone’a.' : 'Blocked in iPhone Settings.',
        action: { label: pl ? 'Ustawienia' : 'Settings', target: 'app' },
      });
    } else {
      checks.push({
        id: 'notifications',
        severity: 'ok',
        title: pl ? 'Powiadomienia (iOS)' : 'iOS notifications',
        detail: pl ? 'Dozwolone.' : 'Allowed.',
      });
    }
    checks.push({
      id: 'iosVoip',
      severity: 'warn',
      title: pl ? 'Dzwonienie na zamkniętym iPhonie' : 'Ringing on a locked iPhone',
      detail: pl
        ? 'W tle przychodzi powiadomienie z dźwiękiem (APNs). Pełnoekranowy dzwonek CallKit wymaga włączenia PushKit VoIP na serwerze.'
        : 'In the background you receive a sound notification (APNs). Full-screen CallKit ringing requires server-side PushKit VoIP.',
    });
    return finalize(checks, pl);
  }

  if (input.platform !== 'android' || !input.native?.available) {
    checks.push({
      id: 'notifications',
      severity: 'warn',
      title: pl ? 'Diagnostyka dzwonka' : 'Ring diagnostics',
      detail: pl
        ? 'Pełne sprawdzenie uprawnień wymaga zainstalowanej aplikacji Android (nie Expo Go).'
        : 'Full permission diagnostics require the native Android build.',
    });
    return finalize(checks, pl);
  }

  const n = input.native;

  // 1. In-app notifications & keep-alive service
  if (!input.noticesEnabled || input.noticesStopped) {
    checks.push({
      id: 'appNotices',
      severity: 'block',
      title: pl ? 'Powiadomienia w Desku' : 'Notifications in Desk',
      detail: input.noticesStopped
        ? (pl ? 'Zatrzymane — usługa w tle nie odbiera połączeń.' : 'Stopped — background service is not listening for calls.')
        : (pl ? 'Wyłączone — Desk nie odbiera połączeń w tle.' : 'Switched off — Desk does not receive calls in background.'),
      action: { label: pl ? 'Włącz' : 'Turn on', target: 'enableNotices' },
    });
  } else if (input.keepAliveRunning === false) {
    checks.push({
      id: 'appNotices',
      severity: 'warn',
      title: pl ? 'Usługa w tle Deska' : 'Desk background service',
      detail: pl
        ? 'Usługa w tle nie działa w tej chwili — włącz powiadomienia albo usuń ograniczenia baterii.'
        : 'Background service is not currently running — enable notifications or remove battery restrictions.',
      action: { label: pl ? 'Wznów' : 'Resume', target: 'enableNotices' },
    });
  } else {
    checks.push({
      id: 'appNotices',
      severity: 'ok',
      title: pl ? 'Powiadomienia w Desku' : 'Notifications in Desk',
      detail: pl ? 'Włączone.' : 'Enabled.',
    });
  }

  // 2. Android notification permission
  if (!n.notifications) {
    checks.push({
      id: 'notifications',
      severity: 'block',
      title: pl ? 'Zgoda na powiadomienia' : 'Notification permission',
      detail: pl
        ? 'System blokuje powiadomienia Deska — telefon nie zadzwoni ani nie pokaże połączenia.'
        : 'Android blocks Desk notifications — the phone will neither ring nor show calls.',
      action: { label: pl ? 'Ustawienia' : 'Settings', target: 'notifications' },
    });
  } else {
    checks.push({
      id: 'notifications',
      severity: 'ok',
      title: pl ? 'Zgoda na powiadomienia' : 'Notification permission',
      detail: pl ? 'Przyznana.' : 'Granted.',
    });
  }

  // 3. Dedicated call channel (`desk-incoming-call-v1`)
  if (n.notifications && !n.callChannelOk) {
    const off = n.callChannelImportance === 0;
    checks.push({
      id: 'callChannel',
      severity: off || n.callChannelSilent ? 'block' : 'warn',
      title: pl ? 'Kanał „Połączenia od agenta”' : '“Calls from the agent” channel',
      detail: off
        ? (pl ? 'Kanał jest wyłączony — włącz go, aby telefon dzwonił.' : 'Channel is disabled — enable it so calls can ring.')
        : n.callChannelSilent
          ? (pl ? 'Kanał jest wyciszony — włącz dźwięk i wysoki priorytet.' : 'Channel is silent — enable sound and high priority.')
          : (pl ? 'Obniżony priorytet — ustaw wysoki z dzwonkiem i wyskakującym powiadomieniem.' : 'Reduced priority — set high importance with ringtone.'),
      action: { label: pl ? 'Kanał' : 'Channel', target: 'callChannel' },
    });
  } else if (n.notifications) {
    checks.push({
      id: 'callChannel',
      severity: 'ok',
      title: pl ? 'Kanał „Połączenia od agenta”' : '“Calls from the agent” channel',
      detail: pl ? 'Wysoki priorytet z dzwonkiem.' : 'High priority with ringtone.',
    });
  }

  // 4. Full-screen intent (Android 14+ special access)
  if (!n.fullScreen) {
    checks.push({
      id: 'fullScreen',
      severity: 'warn',
      title: pl ? 'Powiadomienia pełnoekranowe' : 'Full-screen notifications',
      detail: pl
        ? 'Wyłączone — na zablokowanym ekranie połączenie nie otworzy się na pełny ekran.'
        : 'Disabled — incoming calls will not appear full-screen on the lock screen.',
      action: { label: pl ? 'Zezwól' : 'Allow', target: 'fullScreen' },
    });
  } else {
    checks.push({
      id: 'fullScreen',
      severity: 'ok',
      title: pl ? 'Powiadomienia pełnoekranowe' : 'Full-screen notifications',
      detail: pl ? 'Dozwolone.' : 'Allowed.',
    });
  }

  // 5. Battery optimization
  if (!n.batteryUnrestricted) {
    checks.push({
      id: 'battery',
      severity: 'warn',
      title: pl ? 'Bateria w tle' : 'Background battery',
      detail: pl
        ? 'Oszczędzanie baterii może usypiać Desk i opóźniać albo gubić dzwonki. Ustaw „Bez ograniczeń”.'
        : 'Battery optimization may suspend Desk and delay or drop rings. Set to “Unrestricted”.',
      action: { label: pl ? 'Bateria' : 'Battery', target: 'battery' },
    });
  } else {
    checks.push({
      id: 'battery',
      severity: 'ok',
      title: pl ? 'Bateria w tle' : 'Background battery',
      detail: pl ? 'Bez ograniczeń.' : 'Unrestricted.',
    });
  }

  // 6. Do Not Disturb (never bypassed automatically)
  if (n.dndOn && !n.dndBypass) {
    checks.push({
      id: 'dnd',
      severity: 'block',
      title: pl ? 'Tryb „Nie przeszkadzać”' : 'Do Not Disturb',
      detail: pl
        ? 'Włączony — Android wycisza dzwonek Deska. Wyłącz Nie przeszkadzać albo w ustawieniach kanału połączeń ręcznie włącz wyjątek.'
        : 'Enabled — Android silences Desk rings. Turn off Do Not Disturb or manually allow Desk’s call channel to override it.',
      action: { label: pl ? 'Nie przeszkadzać' : 'Do Not Disturb', target: 'dnd' },
    });
  } else if (n.dndOn && n.dndBypass) {
    checks.push({
      id: 'dnd',
      severity: 'ok',
      title: pl ? 'Tryb „Nie przeszkadzać”' : 'Do Not Disturb',
      detail: pl
        ? 'Włączony, ale kanał połączeń ma Twoją zgodę na wyjątek.'
        : 'Enabled, and you allowed the call channel to override it.',
    });
  } else {
    checks.push({
      id: 'dnd',
      severity: 'ok',
      title: pl ? 'Tryb „Nie przeszkadzać”' : 'Do Not Disturb',
      detail: pl ? 'Wyłączony.' : 'Off.',
    });
  }

  // 7. System ringer mode (if silent or vibrate)
  if (n.ringerMode === 'silent' || n.ringerMode === 'vibrate') {
    checks.push({
      id: 'ringer',
      severity: 'warn',
      title: n.ringerMode === 'silent'
        ? (pl ? 'Dzwonek telefonu wyciszony' : 'Phone ringer is silent')
        : (pl ? 'Telefon w trybie wibracji' : 'Phone is on vibrate only'),
      detail: pl
        ? 'Systemowy przełącznik dźwięku wycisza dzwonek połączeń.'
        : 'The system sound mode silences the incoming ringtone.',
      action: { label: pl ? 'Dźwięk' : 'Sound', target: 'dnd' },
    });
  }

  // 8. Xiaomi MIUI / HyperOS OEM checks (system does not expose an API to read these toggles)
  if (n.xiaomi) {
    checks.push({
      id: 'xiaomiAutostart',
      severity: 'warn',
      title: pl ? 'Autostart w tle (Xiaomi / HyperOS)' : 'Background autostart (Xiaomi / HyperOS)',
      detail: pl
        ? 'Nakładka Xiaomi blokuje autostart po zamknięciu aplikacji. Włącz Autostart i „Brak ograniczeń” baterii dla Deska.'
        : 'Xiaomi blocks autostart after closing apps. Enable Autostart and “No restrictions” battery for Desk.',
      action: { label: pl ? 'Autostart' : 'Autostart', target: 'autostart' },
    });
    checks.push({
      id: 'xiaomiLockscreen',
      severity: 'warn',
      title: pl ? 'Ekran blokady i okna w tle (Xiaomi)' : 'Lock screen & background popups (Xiaomi)',
      detail: pl
        ? 'W „Innych uprawnieniach” włącz „Pokaż na ekranie blokady” oraz „Wyświetlaj wyskakujące okna podczas działania w tle”.'
        : 'In “Other permissions”, enable “Show on Lock screen” and “Display pop-up windows while running in background”.',
      action: { label: pl ? 'Uprawnienia' : 'Permissions', target: 'lockscreen' },
    });
  }

  return finalize(checks, pl);
}

function finalize(checks: ReadinessCheck[], pl: boolean): CallReadinessReport {
  const hasBlock = checks.some((c) => c.severity === 'block');
  const hasWarn = checks.some((c) => c.severity === 'warn');
  if (hasBlock) {
    return {
      status: 'blocked',
      summary: pl
        ? 'Telefon nie zadzwoni — popraw zablokowane ustawienia poniżej.'
        : 'This phone cannot ring right now — fix the blocked settings below.',
      checks,
    };
  }
  if (hasWarn) {
    return {
      status: 'attention',
      summary: pl
        ? 'Telefon może dzwonić, ale sprawdź ostrzeżenia poniżej i zrób próbę z zablokowanym ekranem.'
        : 'This phone can ring, but review the warnings below and run a locked-screen test.',
      checks,
    };
  }
  return {
    status: 'ready',
    summary: pl
      ? 'Wszystkie wykrywalne zgody są włączone. Zrób próbę z zablokowanym ekranem.'
      : 'All detectable permissions are granted. Run a test ring with the screen locked.',
    checks,
  };
}
