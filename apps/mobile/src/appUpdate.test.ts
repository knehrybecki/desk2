import { describe, expect, it } from 'vitest';
import { channelOf, checkUpdate, newestApk, storeLinks } from './appUpdate';

const release = (tag: string, over: object = {}) => ({
  tag_name: tag, draft: false,
  assets: [{ name: `desk-${tag.replace('mobile-v', '')}-android.apk`, browser_download_url: `https://github.com/knehrybecki/desk2/releases/download/${tag}/a.apk` }],
  ...over,
});
const answers = (body: unknown, ok = true) => async () => ({ ok, status: ok ? 200 : 403, json: async () => body });

describe('updates of the phone app', () => {
  it('knows where the app came from', () => {
    expect([channelOf('play', 'android'), channelOf('testflight', 'ios')]).toEqual(['play', 'testflight']);
    // Without the mark from the build script: a file on Android, TestFlight on the iPhone.
    expect([channelOf(undefined, 'android'), channelOf(undefined, 'ios')]).toEqual(['apk', 'testflight']);
    expect(channelOf('play', 'ios')).toBe('testflight');
  });

  it('opens the store app first and a web page when it is missing', () => {
    expect(storeLinks('play')).toEqual(['market://details?id=app.desk2.mobile', 'https://play.google.com/store/apps/details?id=app.desk2.mobile']);
    expect(storeLinks('testflight')).toEqual(['itms-beta://', 'https://apps.apple.com/app/testflight/id899247664']);
  });

  it('takes the highest published phone version, not the desktop one or a draft', () => {
    expect(newestApk([
      release('v9.0.0'), release('mobile-v2.0.9'), release('mobile-v2.0.10'),
      release('mobile-v3.0.0', { draft: true }), release('mobile-v2.1.0', { assets: [] }), release('mobile-v2.2.0-alpha.1'),
    ])).toEqual({ version: '2.0.10', url: 'https://github.com/knehrybecki/desk2/releases/download/mobile-v2.0.10/a.apk' });
  });

  it('never opens a file from outside the releases of Desk', () => {
    const assets = [{ name: 'desk-2.1.0-android.apk', browser_download_url: 'https://example.com/a.apk' }];
    expect(newestApk([release('mobile-v2.1.0', { assets })])).toBeNull();
  });

  it('says whether there is a newer version', async () => {
    expect(await checkUpdate('2.0.3', answers([release('mobile-v2.0.4')]))).toMatchObject({ version: '2.0.4' });
    expect(await checkUpdate('2.0.4', answers([release('mobile-v2.0.4')]))).toBeNull();
    expect(await checkUpdate('2.0.3', answers([]))).toBeNull();
  });

  it('does not call a failed check "up to date"', async () => {
    await expect(checkUpdate('2.0.3', answers({}, false))).rejects.toThrow('403');
    await expect(checkUpdate('2.0.3', answers({ message: 'x' }))).rejects.toThrow();
  });
});
