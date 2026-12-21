import { describe, expect, it } from 'vitest';
import { verifyApkEntries } from '../../../scripts/verify-android-apk.mjs';
describe('APK completeness', () => {
  const complete = ['assets/index.android.bundle', 'lib/arm64-v8a/libdesk_iroh_android.so', 'lib/x86_64/libdesk_iroh_android.so'];
  it('accepts a self-contained two-ABI package', () => expect(() => verifyApkEntries(complete)).not.toThrow());
  it.each(complete)('refuses release without %s', (missing) => {
    expect(() => verifyApkEntries(complete.filter((name) => name !== missing))).toThrow(missing);
  });
});
