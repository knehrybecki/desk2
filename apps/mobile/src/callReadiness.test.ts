import { describe, expect, it } from 'vitest';
import { evaluateCallReadiness, type NativeCallReadiness } from './callReadiness';

const allGoodAndroid: NativeCallReadiness = {
  available: true,
  platform: 'android',
  sdkInt: 36,
  manufacturer: 'Google',
  brand: 'google',
  xiaomi: false,
  notifications: true,
  callChannelImportance: 4,
  callChannelOk: true,
  callChannelSilent: false,
  fullScreen: true,
  batteryUnrestricted: true,
  dndOn: false,
  dndBypass: false,
  ringerMode: 'normal',
};

describe('evaluateCallReadiness', () => {
  it('reports ready on stock Android when every permission is granted and DND is off', () => {
    const res = evaluateCallReadiness({
      platform: 'android',
      locale: 'pl',
      native: allGoodAndroid,
      noticesEnabled: true,
      noticesStopped: false,
      keepAliveRunning: true,
    });
    expect(res.status).toBe('ready');
    expect(res.checks.every((c) => c.severity === 'ok')).toBe(true);
    expect(res.checks.some((c) => c.id === 'xiaomiAutostart')).toBe(false);
  });

  it('flags missing notifications, full-screen, battery, DND, and Xiaomi autostart/lockscreen with exact setting targets', () => {
    const res = evaluateCallReadiness({
      platform: 'android',
      locale: 'pl',
      native: {
        ...allGoodAndroid,
        manufacturer: 'Xiaomi',
        brand: 'Redmi',
        xiaomi: true,
        notifications: false,
        fullScreen: false,
        batteryUnrestricted: false,
        dndOn: true,
        dndBypass: false,
        ringerMode: 'silent',
      },
      noticesEnabled: false,
      noticesStopped: true,
      keepAliveRunning: false,
    });
    expect(res.status).toBe('blocked');
    const byId = Object.fromEntries(res.checks.map((c) => [c.id, c]));
    expect(byId.appNotices.severity).toBe('block');
    expect(byId.appNotices.action?.target).toBe('enableNotices');
    expect(byId.notifications.severity).toBe('block');
    expect(byId.notifications.action?.target).toBe('notifications');
    expect(byId.fullScreen.severity).toBe('warn');
    expect(byId.fullScreen.action?.target).toBe('fullScreen');
    expect(byId.battery.severity).toBe('warn');
    expect(byId.battery.action?.target).toBe('battery');
    expect(byId.dnd.severity).toBe('block');
    expect(byId.dnd.action?.target).toBe('dnd');
    expect(byId.ringer.severity).toBe('warn');
    expect(byId.xiaomiAutostart.severity).toBe('warn');
    expect(byId.xiaomiAutostart.action?.target).toBe('autostart');
    expect(byId.xiaomiLockscreen.severity).toBe('warn');
    expect(byId.xiaomiLockscreen.action?.target).toBe('lockscreen');
  });

  it('respects user-granted DND bypass on the call channel without ever asking to bypass DND automatically', () => {
    const blocked = evaluateCallReadiness({
      platform: 'android',
      locale: 'en',
      native: { ...allGoodAndroid, dndOn: true, dndBypass: false },
      noticesEnabled: true,
      noticesStopped: false,
      keepAliveRunning: true,
    });
    expect(blocked.status).toBe('blocked');
    expect(blocked.checks.find((c) => c.id === 'dnd')?.severity).toBe('block');

    const allowed = evaluateCallReadiness({
      platform: 'android',
      locale: 'en',
      native: { ...allGoodAndroid, dndOn: true, dndBypass: true },
      noticesEnabled: true,
      noticesStopped: false,
      keepAliveRunning: true,
    });
    expect(allowed.status).toBe('ready');
    expect(allowed.checks.find((c) => c.id === 'dnd')?.severity).toBe('ok');
  });

  it('blocks when the dedicated call channel is disabled or silenced', () => {
    const res = evaluateCallReadiness({
      platform: 'android',
      locale: 'pl',
      native: { ...allGoodAndroid, callChannelOk: false, callChannelImportance: 2, callChannelSilent: true },
      noticesEnabled: true,
      noticesStopped: false,
      keepAliveRunning: true,
    });
    expect(res.status).toBe('blocked');
    const ch = res.checks.find((c) => c.id === 'callChannel');
    expect(ch?.severity).toBe('block');
    expect(ch?.action?.target).toBe('callChannel');
  });

  it('honestly describes iOS background notification limits without claiming CallKit VoIP works', () => {
    const res = evaluateCallReadiness({
      platform: 'ios',
      locale: 'pl',
      native: null,
      noticesEnabled: true,
      noticesStopped: false,
      iosPermissionGranted: true,
    });
    expect(res.status).toBe('attention');
    expect(res.checks.find((c) => c.id === 'iosVoip')?.detail).toMatch(/nie dzwoni wtedy|does not ring then/);
  });
});
