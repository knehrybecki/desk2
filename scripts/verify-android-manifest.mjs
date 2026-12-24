#!/usr/bin/env node
import { readFileSync } from 'node:fs';

/** Permissions that Desk does not use. The Expo template or a library may bring them back. */
export const UNWANTED = ['android.permission.SYSTEM_ALERT_WINDOW'];

/** Fail the release if the merged manifest asks for a permission that Desk does not use. */
export function verifyManifest(xml) {
  if (!/<manifest[\s>]/.test(xml)) throw new Error('This is not an Android manifest');
  const asked = [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<uses-permission(?:-sdk-23)?\s[^>]*>/g)]
    .filter(([tag]) => !/tools:node\s*=\s*["']remove["']/.test(tag))
    .map(([tag]) => /android:name\s*=\s*["']([^"']+)["']/.exec(tag)?.[1]);
  const found = UNWANTED.filter((name) => asked.includes(name));
  if (found.length) throw new Error(`Unwanted Android permissions: ${found.join(', ')}`);
}
if (process.argv[1]?.endsWith('/verify-android-manifest.mjs')) {
  const file = process.argv[2];
  if (!file) throw new Error('Pass the path of the merged AndroidManifest.xml');
  verifyManifest(readFileSync(file, 'utf8'));
  console.log('The merged manifest has no unwanted permissions.');
}
