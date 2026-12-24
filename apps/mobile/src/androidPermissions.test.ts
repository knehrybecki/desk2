import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UNWANTED, verifyManifest } from '../../../scripts/verify-android-manifest.mjs';

const root = resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const manifest = (inside: string) => `<?xml version="1.0"?>\n<manifest xmlns:android="a" xmlns:tools="b">${inside}</manifest>`;
const OVERLAY = 'android.permission.SYSTEM_ALERT_WINDOW';

describe('permissions of the Android release', () => {
  it('does not ask to draw over other apps: only the developer menu of a debug build needs it', () => {
    expect(UNWANTED).toContain(OVERLAY);
    // `blockedPermissions` also removes what a library brings with it.
    expect(JSON.parse(read('apps/mobile/app.json')).expo.android.blockedPermissions).toEqual(expect.arrayContaining(UNWANTED));
  });
  it('refuses a merged manifest that has it again', () => {
    expect(() => verifyManifest(manifest(`<uses-permission android:name="${OVERLAY}"/>`))).toThrow(OVERLAY);
    expect(() => verifyManifest(manifest(`<uses-permission\n    android:maxSdkVersion="32"\n    android:name="${OVERLAY}" />`))).toThrow(OVERLAY);
    expect(() => verifyManifest(manifest(`<uses-permission-sdk-23 android:name='${OVERLAY}'/>`))).toThrow(OVERLAY);
  });
  it('accepts a manifest without it, and one that removes it', () => {
    expect(() => verifyManifest(manifest('<uses-permission android:name="android.permission.CAMERA"/>'))).not.toThrow();
    expect(() => verifyManifest(manifest(`<uses-permission android:name="${OVERLAY}" tools:node="remove"/>`))).not.toThrow();
    expect(() => verifyManifest('')).toThrow('not an Android manifest');
  });
  it('is checked on what Gradle has merged, in every build for people', () => {
    const local = read('scripts/release-mobile.sh');
    for (const step of ['android', 'play']) {
      const body = local.slice(local.indexOf(`\n${step}() {`)).split('\n}')[0];
      // Before the file gets the private key.
      expect(body.indexOf('verify-android-manifest.mjs')).toBeGreaterThan(body.indexOf('./gradlew'));
      expect(body.indexOf('verify-android-manifest.mjs')).toBeLessThan(body.indexOf('KEYSTORE_PASSWORD='));
    }
    expect(read('.github/workflows/mobile-release.yml')).toContain('verify-android-manifest.mjs');
  });
});
