import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const root = resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
describe('mobile distribution contracts', () => {
  it('ships both native Android ABIs and a release bundle', () => {
    const script = read('apps/mobile/native/build-android.sh');
    expect(script).toContain('arm64-v8a'); expect(script).toContain('x86_64'); expect(script).toContain('--locked');
    const gradle = read('apps/mobile/modules/desk-iroh/android/build.gradle');
    expect(gradle).toContain('externalNativeBuild'); expect(gradle).toContain('buildRustIroh');
    const release = read('.github/workflows/mobile-release.yml');
    for (const text of ['sdkmanager --licenses', 'assembleRelease', 'verify-android-apk.mjs', 'environment: release']) expect(release).toContain(text);
  });
  it('releases the phone apps apart from the desktop app', () => {
    const mobile = read('.github/workflows/mobile-release.yml');
    // A tag must not start a second build next to the one from the owner's Mac.
    expect(mobile).not.toContain('tags:');
    const local = read('scripts/release-mobile.sh');
    for (const text of ['build-ios.sh', 'expo prebuild --platform ios', 'build-ipa.sh', 'publish-mobile.sh', 'verify-android-apk.mjs']) {
      expect(mobile).toContain(text);
      expect(local).toContain(text);
    }
    expect(read('.github/workflows/release.yml')).not.toMatch(/android|ios/i);
  });
  it('gives the stores a build number that they have not seen yet', async () => {
    const { default: withBuildNumber } = await import('../app.config.js');
    const { expo } = JSON.parse(read('apps/mobile/app.json'));
    const store = withBuildNumber({ config: structuredClone(expo) }, { DESK_BUILD_NUMBER: '512' });
    expect([store.android.versionCode, store.ios.buildNumber]).toEqual([512, '512']);
    expect(store).toMatchObject({ version: expo.version, android: expo.android, ios: expo.ios });
    // Without it (Expo Go, CI) nothing changes; a wrong one must not reach a store.
    expect(withBuildNumber({ config: structuredClone(expo) }, {})).toEqual(expo);
    expect(() => withBuildNumber({ config: structuredClone(expo) }, { DESK_BUILD_NUMBER: '1.2' })).toThrow('DESK_BUILD_NUMBER');
  });
  it('creates a separate development app without changing the store configuration', async () => {
    const { default: configure } = await import('../app.config.js');
    const { expo } = JSON.parse(read('apps/mobile/app.json'));
    const base = { config: structuredClone(expo) };
    expect(configure(base, {})).toEqual(expo);
    expect(() => configure(base, { DESK_VARIANT: 'unknown' })).toThrow('Unknown DESK_VARIANT');
    expect(() => configure(base, { DESK_VARIANT: '' })).toThrow('Unknown DESK_VARIANT');

    const dev = configure(base, { DESK_VARIANT: 'dev' });
    expect(dev).toMatchObject({
      name: 'Desk Dev', scheme: 'desk-dev',
      android: { package: 'app.desk2.mobile.dev', scheme: 'desk' },
      ios: { bundleIdentifier: 'app.desk2.mobile.dev' },
    });
    // Expo's Android Scheme plugin concatenates top-level scheme and android.scheme without deduplicating.
    const toList = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []);
    const androidSchemes = [...toList(dev.scheme), ...toList(dev.android.scheme)];
    expect(androidSchemes).toEqual(['desk-dev', 'desk']);
    expect(new Set(androidSchemes).size).toBe(androidSchemes.length);

    expect(dev.android).not.toHaveProperty('versionCode');
    expect(dev.ios).not.toHaveProperty('buildNumber');
    const numbered = configure(base, { DESK_VARIANT: 'dev', DESK_BUILD_NUMBER: '512' });
    expect([numbered.android.versionCode, numbered.ios.buildNumber]).toEqual([512, '512']);
    expect(numbered.android.package).toBe('app.desk2.mobile.dev');

    // Native settings and notification intents must target the running app package, not hardcode the store id.
    const calls = read('apps/mobile/modules/desk-calls/android/src/main/java/expo/modules/deskcalls/DeskCallsModule.kt');
    expect(calls).toContain('val pkg = context.packageName');
    expect(calls).not.toContain('app.desk2.mobile');
    const keepAlive = read('apps/mobile/modules/desk-iroh/android/src/main/java/expo/modules/deskiroh/DeskKeepAliveService.kt');
    expect(keepAlive).toContain('Intent(Intent.ACTION_VIEW, link("desk://notifications", notice.kind)).setPackage(packageName)');
    expect(keepAlive).not.toContain('app.desk2.mobile');
  });
  it('keeps the store builds out of the public draft', () => {
    const local = read('scripts/release-mobile.sh');
    expect(local).toContain('STORE="$MOBILE/build/store"');
    expect(local).toContain('bundleRelease');
    expect(local).toContain('native/export-store-ios.plist');
    expect(read('apps/mobile/native/export-store-ios.plist')).toContain('app-store-connect');
  });
  it('tells each build where its updates come from', () => {
    const local = read('scripts/release-mobile.sh');
    for (const [step, channel] of [['android', 'apk'], ['play', 'play'], ['archive_ios', 'testflight']]) {
      const body = local.slice(local.indexOf(`\n${step}() {`)).split('\n}')[0];
      expect(body).toContain(`export EXPO_PUBLIC_DESK_CHANNEL=${channel}`);
      if (step !== 'archive_ios') expect(body).toContain(':app:createBundleReleaseJsAndAssets --rerun');
    }
  });
  it('shows the Desk logo instead of the one from the Expo template', () => {
    const png = (name: string) => readFileSync(resolve(root, 'apps/mobile/assets', name));
    // The same picture as on the computer.
    expect(png('splash-icon.png').readUInt32BE(16)).toBe(readFileSync(resolve(root, 'apps/desktop/public/logo.png')).readUInt32BE(16));
    expect(read('apps/mobile/src/desk/StartScreens.tsx')).toContain('assets/logo.png');
    // Apple takes an icon only without transparency: colour type 2 is plain RGB.
    expect([png('icon.png').readUInt32BE(16), png('icon.png')[25]]).toEqual([1024, 2]);
  });
  it('keeps secure storage out of Android backups and supports explicit desk pairing links', () => {
    const config = JSON.parse(read('apps/mobile/app.json')).expo;
    expect(config.android.package).toBe('app.desk2.mobile');
    expect(config.android.allowBackup).toBe(false); expect(config.scheme).toBe('desk');
    expect(config.version).toBe(JSON.parse(read('package.json')).version);
  });
  it('declares an unexported Android remoteMessaging Foreground Service for iroh P2P notifications', () => {
    const manifest = read('apps/mobile/modules/desk-iroh/android/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE');
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING');
    expect(manifest).toContain('android.permission.POST_NOTIFICATIONS');
    expect(manifest).toContain('expo.modules.deskiroh.DeskKeepAliveService');
    expect(manifest).toContain('android:exported="false"');
    expect(manifest).toContain('android:foregroundServiceType="remoteMessaging"');
    const service = read('apps/mobile/modules/desk-iroh/android/src/main/java/expo/modules/deskiroh/DeskKeepAliveService.kt');
    expect(service).toContain('FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING');
    expect(service).toContain('IMPORTANCE_LOW');
    expect(service).toContain('ACTION_STOP');
    expect(service).toContain('START_STICKY');
    // Google Play: the user can stop it, and after a restart of the phone it asks the same rule.
    expect(service).toContain('.addAction(button(inAppLanguage("Zatrzymaj", "Stop"), ACTION_PAUSE))');
    expect(read('apps/mobile/modules/desk-iroh/android/src/main/java/expo/modules/deskiroh/DeskWakeReceiver.kt')).toContain('if (DeskKeepAliveService.mayRun(context))');
    // Notices come without JavaScript, also with the screen off and after a restart of the phone.
    for (const text of ['WAKE_LOCK', 'RECEIVE_BOOT_COMPLETED', 'DeskWakeReceiver', 'MY_PACKAGE_REPLACED']) expect(manifest).toContain(text);
    expect(read('apps/mobile/src/approvalNotifications.ts')).toContain("APPROVAL_NOTIFICATION_CHANNEL = 'approval_requests'");
    expect(service).toContain('NOTICE_CHANNEL_ID = "approval_requests"');
    // Background/closed incoming calls ring on the dedicated call channel with full-screen intent when allowed.
    for (const flag of ['CALL_CHANNEL_ID = "desk-incoming-call-v1"', 'CATEGORY_CALL', 'setFullScreenIntent', 'FLAG_INSISTENT', 'setTimeoutAfter(60_000)', 'isInteractive', 'onTaskRemoved', 'isCallSilenced', 'MISSED_CALL', 'desk://open?chat=']) {
      expect(service).toContain(flag);
    }
    expect(service).not.toContain('setBypassDnd');
  });
  it('tells iOS that the app speaks Polish, or a Polish iPhone gives it English', () => {
    const config = JSON.parse(read('apps/mobile/app.json')).expo;
    expect(config.ios.infoPlist.CFBundleLocalizations).toEqual(['pl', 'en']);
  });
  it('asks for permissions in English and, on a Polish iPhone, in Polish', () => {
    const config = JSON.parse(read('apps/mobile/app.json')).expo;
    const { en, pl } = config.locales;
    expect(Object.keys(pl.ios)).toEqual(Object.keys(en.ios));
    // What the plugins write to Info.plist is the text for every other language.
    const asked = config.plugins.flatMap((p: unknown) => (Array.isArray(p) ? Object.entries(p[1]) : []))
      .filter(([key]: [string]) => key.endsWith('Permission')).map(([, text]: [string, string]) => text);
    // No plugin asks for this one: the sheet that saves a picture does.
    asked.push(config.ios.infoPlist.NSPhotoLibraryAddUsageDescription);
    expect(new Set(asked)).toEqual(new Set(Object.values(en.ios)));
    for (const text of Object.values(en.ios)) expect(text).not.toMatch(/[ąćęłńóśźż]/i);
  });
  it('declares iOS APNs and PushKit/CallKit VoIP support for native Apple notifications', () => {
    const config = JSON.parse(read('apps/mobile/app.json')).expo;
    expect(config.ios.infoPlist.UIBackgroundModes).toEqual(expect.arrayContaining(['remote-notification', 'voip']));
    expect(config.ios.entitlements['aps-environment']).toBe('production');
    const podspec = read('apps/mobile/modules/desk-calls/ios/DeskCalls.podspec');
    expect(podspec).toContain('CallKit');
    expect(podspec).toContain('PushKit');
    const swift = read('apps/mobile/modules/desk-calls/ios/DeskCallsModule.swift');
    expect(swift).toContain('CXProvider');
    expect(swift).toContain('PKPushRegistry');
    expect(swift).toContain('reportNewIncomingCall');
  });
  it('documents free Personal Team builds and the seven-day renewal limitation', () => {
    const doc = read('docs/IPHONE.md');
    for (const text of ['Personal Team', '7 dni', 'SideStore', 'LocalDevVPN', 'build-ios.sh', 'Release', 'ntfy']) expect(doc).toContain(text);
    expect(doc).toContain('usunięty z App Store'); expect(doc).toContain('nie jest wymagany');
  });
});
