#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

/** Fail the release if it needs Metro or lacks either promised native ABI. */
export function verifyApkEntries(entries) {
  const names = new Set(entries.map((name) => name.trim()));
  const required = ['assets/index.android.bundle', ...['arm64-v8a', 'x86_64'].map(
    (abi) => `lib/${abi}/libdesk_iroh_android.so`
  )];
  const missing = required.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`Incomplete Android APK: ${missing.join(', ')}`);
}
if (process.argv[1]?.endsWith('/verify-android-apk.mjs')) {
  const apk = process.argv[2];
  if (!apk || !statSync(apk).isFile()) throw new Error('Pass the built APK path');
  verifyApkEntries(execFileSync('unzip', ['-Z1', apk], {encoding:'utf8'}).split('\n'));
  console.log('APK contains the bundled JS and both native iroh ABIs.');
}
