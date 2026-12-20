// Offline MediaPipe assets for the gesture engine (nothing is fetched at runtime).
//   node scripts/mediapipe-assets.mjs            copies the wasm runtime from node_modules into public/mediapipe
//                                                (runs before dev and build; no network) and reports missing models.
//   node scripts/mediapipe-assets.mjs --models   also downloads the three .task models into public/models and
//                                                verifies SHA-256 (run once by hand: this is the only network use).
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const fromRoot = (path) => fileURLToPath(new URL('../' + path, import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const download = process.argv.includes('--models');
const models = {
  hand_landmarker: 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
  face_landmarker: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  gesture_recognizer: '97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482',
};
const urlOf = (name) =>
  'https://storage.googleapis.com/mediapipe-models/' + name + '/' + name + '/float16/1/' + name + '.task';

async function prepareModel(name, expected) {
  const dest = fromRoot('public/models/' + name + '.task');
  try {
    if (sha256(await readFile(dest)) === expected) return;
    console.warn('Niezgodny SHA-256 modelu: ' + name);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!download) {
    console.warn('Brak modelu ' + name + ': pnpm --filter @desk2/desktop assets:models (pobiera ' + urlOf(name) + ')');
    return;
  }
  const response = await fetch(urlOf(name), { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(name + ': niezgodna suma SHA-256');
  const temp = dest + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, bytes);
    await rename(temp, dest);
  } finally {
    await rm(temp, { force: true });
  }
}

await mkdir(fromRoot('public/models'), { recursive: true });
await Promise.all([
  cp(fromRoot('node_modules/@mediapipe/tasks-vision/wasm'), fromRoot('public/mediapipe'), { recursive: true }),
  ...Object.entries(models).map(([name, hash]) => prepareModel(name, hash)),
]);
console.log('MediaPipe: lokalne pliki WASM gotowe' + (download ? ', modele zweryfikowane.' : '.'));
