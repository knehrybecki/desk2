import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lastSent, playKey, readBundleManifest, readOptions, recordSent, sendToPlay, upload } from '../../../scripts/store-upload.mjs';

const root = resolve(import.meta.dirname, '../../..');
const { expo } = JSON.parse(readFileSync(resolve(root, 'apps/mobile/app.json'), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'desk-store-upload-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const pair = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const keyFile = { type: 'service_account', client_email: 'desk@example.iam.gserviceaccount.com', private_key: pair.privateKey };
const key = { email: keyFile.client_email, privateKey: pair.privateKey };
const COMMIT = 'a'.repeat(40);

/** One protobuf field with a length, as in the manifest of an AAB. */
const field = (number: number, value: Buffer | string) => {
  const bytes = Buffer.from(value as string);
  const size = [];
  for (let left = bytes.length; ; left >>= 7) {
    size.push(left > 127 ? (left & 127) | 128 : left);
    if (left < 128) break;
  }
  return Buffer.concat([Buffer.from([number * 8 + 2, ...size]), bytes]);
};
const manifest = (values: Record<string, string>) => field(1, Buffer.concat([
  field(3, 'manifest'),
  ...Object.entries(values).map(([name, value]) => field(4, Buffer.concat([field(2, name), field(3, value), Buffer.from([4 * 8, 1])]))),
]));

/** Google Play without the network: keeps every request and what the edit would release. */
function fakeGoogle(answers: Record<string, any> = {}) {
  const calls: { method: string; url: string; body: any; headers: any }[] = [];
  const request = async (url: string, init: any) => {
    calls.push({ method: init.method, url, body: init.body, headers: init.headers });
    const step = url.startsWith('https://oauth2') ? 'token' : init.method === 'DELETE' ? 'delete'
      : url.includes('/upload/') ? 'upload' : url.includes(':commit') ? 'commit' : url.endsWith('/bundles') ? 'bundles' : url.endsWith('/tracks') ? 'tracks'
        : init.method === 'PUT' ? 'track' : 'insert';
    const usual: Record<string, any> = {
      token: { access_token: 'ACCESS' }, insert: { id: 'edit1' }, delete: {}, commit: { id: 'edit1' }, track: {},
      bundles: { bundles: [{ versionCode: 364 }] },
      tracks: { tracks: [{ track: 'production' }, { track: 'qa', releases: [{ versionCodes: ['364'] }] }] },
      upload: init.body && step === 'upload' ? { versionCode: 400, sha256: createHash('sha256').update(init.body).digest('hex') } : {},
    };
    const answer = answers[step] ?? usual[step];
    if (answer instanceof Error) throw answer;
    const { status = 200, ...data } = answer;
    return new Response(JSON.stringify(data), { status });
  };
  return { calls, request, steps: () => calls.map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, '').replace(`/androidpublisher/v3/applications/${expo.android.package}`, '')}`) };
}

describe('sending the AAB to Google Play', () => {
  const build = { key, id: 'app.desk2.mobile', number: 400, bundle: Buffer.from('the aab') };

  it('releases one edit on the internal track and leaves a running review alone', async () => {
    const google = fakeGoogle();
    expect(await sendToPlay({ ...build, request: google.request })).toEqual({ track: 'qa' });
    expect(google.steps()).toEqual([
      'POST /token', 'POST /edits', 'GET /edits/edit1/bundles', 'GET /edits/edit1/tracks',
      'POST /upload/edits/edit1/bundles?uploadType=media', 'PUT /edits/edit1/tracks/qa',
      'POST /edits/edit1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW',
    ]);
    expect(JSON.parse(google.calls[5].body)).toEqual({ track: 'qa', releases: [{ versionCodes: ['400'], status: 'completed' }] });
    expect(google.calls[4].headers.authorization).toBe('Bearer ACCESS');
  });

  it('signs in with a short claim signed by the key', async () => {
    const google = fakeGoogle();
    await sendToPlay({ ...build, dryRun: true, request: google.request });
    const [head, claim, signature] = google.calls[0].body.get('assertion').split('.');
    expect(createVerify('RSA-SHA256').update(`${head}.${claim}`).verify(pair.publicKey, signature, 'base64url')).toBe(true);
    const said = JSON.parse(Buffer.from(claim, 'base64url').toString());
    expect(said).toMatchObject({ iss: key.email, aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/androidpublisher' });
    expect(said.exp - said.iat).toBe(3600);
  });

  it('sends no file and releases nothing in a dry run', async () => {
    const google = fakeGoogle({ tracks: { tracks: [{ track: 'internal' }] } });
    expect(await sendToPlay({ ...build, dryRun: true, request: google.request })).toEqual({ track: 'internal' });
    expect(google.steps().slice(1)).toEqual(['POST /edits', 'GET /edits/edit1/bundles', 'GET /edits/edit1/tracks', 'DELETE /edits/edit1']);
  });

  it('refuses a number that Google already has, in the builds or on a track', async () => {
    for (const answers of [{ bundles: { bundles: [{ versionCode: 400 }] } }, { tracks: { tracks: [{ track: 'qa' }, { track: 'beta', releases: [{ versionCodes: ['401'] }] }] } }]) {
      const google = fakeGoogle(answers);
      await expect(sendToPlay({ ...build, request: google.request })).rejects.toThrow('is not greater than 40');
      expect(google.steps().at(-1)).toBe('DELETE /edits/edit1');
      expect(google.steps().join()).not.toMatch(/upload|commit/);
    }
  });

  it('never falls back to another track', async () => {
    const google = fakeGoogle({ tracks: { tracks: [{ track: 'production' }, { track: 'alpha' }, { track: 'wear:qa' }] } });
    await expect(sendToPlay({ ...build, request: google.request })).rejects.toThrow('no internal testing track');
    expect(google.steps().join()).not.toMatch(/upload|PUT|commit/);
  });

  it('deletes the edit and says what Google said when a step fails', async () => {
    const google = fakeGoogle({ commit: { status: 400, error: { message: 'You already have changes in review.' } } });
    await expect(sendToPlay({ ...build, request: google.request })).rejects.toThrow('Google Play, release: You already have changes in review. (400)');
    expect(google.steps().at(-1)).toBe('DELETE /edits/edit1');
    await expect(sendToPlay({ ...build, request: fakeGoogle({ upload: { versionCode: 400, sha256: 'other' } }).request })).rejects.toThrow('another file');
    await expect(sendToPlay({ ...build, request: fakeGoogle({ commit: { status: 400, error: { message: 'Only releases with status draft may be created on draft app.' } } }).request })).rejects.toThrow('--draft');
    // No answer to the last step: the build may be there, so do not call it a failure.
    await expect(sendToPlay({ ...build, request: fakeGoogle({ commit: new Error('socket') }).request })).rejects.toThrow('look in Play Console');
  });

  it('can leave the release as a draft', async () => {
    const google = fakeGoogle();
    await sendToPlay({ ...build, draft: true, request: google.request });
    expect(JSON.parse(google.calls[5].body).releases[0].status).toBe('draft');
  });
});

describe('the key for Google Play', () => {
  const none = () => { throw new Error('not found'); };
  const outside = (command: string) => { if (command === 'git') throw new Error('not a repository'); };

  it('says what to set up when there is none', () => {
    expect(() => playKey({}, none)).toThrow(/service account[\s\S]*Play Console[\s\S]*DESK_PLAY_KEY_FILE/);
  });
  it('comes from the keychain or from a file outside every repository', () => {
    expect(playKey({}, () => Buffer.from(JSON.stringify(keyFile)).toString('base64'))).toEqual(key);
    const file = join(work, 'key.json');
    writeFileSync(file, JSON.stringify(keyFile));
    expect(playKey({ DESK_PLAY_KEY_FILE: file }, outside)).toEqual(key);
    expect(() => playKey({ DESK_PLAY_KEY_FILE: file }, () => '.git')).toThrow('inside a repository');
    expect(() => playKey({ DESK_PLAY_KEY_FILE: join(work, 'none.json') }, outside)).toThrow('does not exist');
  });
  it('is never in an error', async () => {
    const secret = 'SECRET-PART-OF-THE-KEY';
    for (const text of [`{"private_key": "${secret}`, `{"type":"service_account","private_key":"${secret}"}`, secret]) {
      try { playKey({}, () => text); expect.unreachable(); } catch (e) { expect(String((e as Error).stack)).not.toContain(secret); }
    }
    const wrong = sendToPlay({ key: { email: 'x', privateKey: secret }, id: 'x', number: 400, request: fakeGoogle().request });
    await expect(wrong).rejects.toThrow('cannot be read');
    await expect(wrong).rejects.not.toThrow(secret);
  });
});

describe('what may be sent', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(work, 'case-')); });
  const lines: string[] = [];

  /** The Mac without its tools: a clean commit and one good build, unless the case says otherwise. */
  function mac(change: { status?: string; version?: string; number?: string; id?: string; signed?: string; source?: string; build?: string; keychain?: boolean } = {}) {
    const ran: string[] = [];
    const app = { id: change.id ?? expo.android.package, version: change.version ?? expo.version, number: change.number ?? '400' };
    const run = (command: string, args: string[]) => {
      ran.push([command, ...args].join(' '));
      if (command === 'git') return args[0] === 'status' ? change.status ?? '' : args[0] === 'rev-parse' ? `${COMMIT}\n` : '';
      if (command === 'unzip') return manifest({ versionCode: app.number, versionName: app.version, package: app.id });
      if (command.endsWith('jarsigner')) return change.signed ?? 'jar verified.';
      if (command === 'plutil') return `${{ CFBundleIdentifier: app.id, CFBundleShortVersionString: app.version, CFBundleVersion: app.number }[args[1]]}\n`;
      if (command === 'codesign' && change.signed) throw new Error('codesign failed');
      if (command === 'security') { if (change.keychain === false) throw new Error('none'); return JSON.stringify(keyFile); }
      return '';
    };
    const env = { DESK_BUILD_NUMBER: change.build ?? '400', DESK_RELEASE_RECORD: join(dir, 'record/sent.json'), DESK_APPLE_TEAM: 'ABCDE12345' };
    const file = join(dir, 'desk.build');
    mkdirSync(file, { recursive: true });
    writeFileSync(`${file}.source`, `${change.source ?? COMMIT}\n`);
    const google = fakeGoogle();
    const send = (store: string, ...options: string[]) => upload([store, file, ...options], { env, run, request: google.request, log: (line) => lines.push(line) });
    return { send, ran, google, env };
  }

  it('refuses the same things for both stores before anything leaves the Mac', async () => {
    for (const store of ['play', 'testflight']) {
      const cases: [Parameters<typeof mac>[0], string][] = [
        [{ status: ' M App.tsx\n' }, 'The worktree has changes'],
        [{ build: '364' }, 'Build 364 is not greater than 364'],
        [{ build: '' }, 'must be a whole number'],
        [{ version: '1.0.0' }, `The version in the file is 1.0.0, not ${expo.version}`],
        [{ number: '399' }, 'The build number in the file is 399, not 400'],
        [{ id: 'app.other' }, 'The identifier in the file is app.other'],
        [{ source: 'b'.repeat(40) }, 'not built from this commit'],
        [{ source: 'changed files' }, 'not built from this commit'],
        [{ signed: 'jar verified. CN=Android Debug' }, store === 'play' ? 'does not have the private key' : 'codesign failed'],
      ];
      for (const [change, error] of cases) {
        const { send, ran, google, env } = mac(change);
        await expect(send(store), `${store}: ${error}`).rejects.toThrow(error);
        expect(google.calls).toEqual([]);
        expect(ran.join('\n')).not.toContain('xcodebuild');
        expect(existsSync(env.DESK_RELEASE_RECORD)).toBe(false);
      }
    }
  });

  it('sends the archive to Apple with the upload options and remembers the number', async () => {
    const { send, ran, env } = mac();
    await send('testflight');
    expect(ran.at(-1)?.replaceAll('\\', '/')).toMatch(/^xcodebuild -exportArchive .*native\/upload-store-ios\.plist -allowProvisioningUpdates$/);
    expect(ran.find((line) => line.startsWith('codesign'))).toContain('certificate leaf[subject.OU] = "ABCDE12345"');
    expect(lastSent('testflight', env)).toBe(400);
    expect(lastSent('play', env)).toBe(364);
    await expect(send('testflight')).rejects.toThrow('Build 400 is not greater than 400');
  });

  it('does not remember a number when Apple refuses the archive', async () => {
    const { env, ran } = mac();
    const run = (command: string, args: string[]) => {
      if (command === 'xcodebuild') throw new Error('xcodebuild failed');
      return command === 'git' ? (args[0] === 'status' ? '' : COMMIT) : command === 'plutil' ? { CFBundleIdentifier: expo.ios.bundleIdentifier, CFBundleShortVersionString: expo.version, CFBundleVersion: '400' }[args[1]] ?? '' : '';
    };
    await expect(upload(['testflight', join(dir, 'desk.build')], { env, run, log: () => {} })).rejects.toThrow('xcodebuild failed');
    expect(ran).toEqual([]);
    expect(existsSync(env.DESK_RELEASE_RECORD)).toBe(false);
  });

  it('checks everything in a dry run and sends nothing', async () => {
    for (const store of ['play', 'testflight']) {
      const { send, ran, google, env } = mac();
      await send(store, '--dry-run');
      expect(lines.at(-1)).toMatch(/^Dry run: .*nothing was sent\.$/i);
      expect(ran.join('\n')).not.toContain('xcodebuild');
      expect(google.steps().join()).not.toMatch(/upload|PUT|commit/);
      expect(existsSync(env.DESK_RELEASE_RECORD)).toBe(false);
      await expect(mac({ status: '?? new.ts\n' }).send(store, '--dry-run')).rejects.toThrow('The worktree has changes');
    }
  });

  it('stops before the long build when the key of Google Play is missing', async () => {
    await expect(mac({ keychain: false }).send('play', '--before-build')).rejects.toThrow('There is no key for Google Play');
    await mac({ keychain: false }).send('testflight', '--before-build');
  });

  it('allows only the internal track', () => {
    expect(readOptions(['play', 'a.aab', '--track', 'internal', '--dry-run'])).toMatchObject({ dryRun: true, draft: false });
    for (const track of ['production', 'beta', 'alpha', 'qa', undefined]) expect(() => readOptions(['play', 'a.aab', '--track', ...(track ? [track] : [])])).toThrow('Only the internal track');
    for (const args of [[], ['play'], ['play', '--dry-run'], ['other', 'x'], ['play', 'x', '--dryrun'], ['testflight', 'x', '--track', 'internal']]) expect(() => readOptions(args)).toThrow();
  });

  it('does not guess the last number from a broken record', () => {
    const env = { DESK_RELEASE_RECORD: join(dir, 'sent.json') };
    recordSent('play', 500, env);
    recordSent('testflight', 501, env);
    expect([lastSent('play', env), lastSent('testflight', env)]).toEqual([500, 501]);
    writeFileSync(env.DESK_RELEASE_RECORD, 'broken');
    expect(() => lastSent('play', env)).toThrow('cannot be read');
  });

  it('reads the manifest of an AAB and refuses one that is cut off', () => {
    const bytes = manifest({ versionCode: '1234567', versionName: '2.0.11', package: 'app.desk2.mobile' });
    expect(readBundleManifest(bytes)).toEqual({ id: 'app.desk2.mobile', version: '2.0.11', number: 1234567 });
    expect(() => readBundleManifest(bytes.subarray(0, 40))).toThrow('cut off');
  });

  it('is what release-mobile.sh calls, with the archive kept', () => {
    const script = readFileSync(resolve(root, 'scripts/release-mobile.sh'), 'utf8');
    const step = (name: string) => script.slice(script.indexOf(`\n${name}() {`)).split('\n}')[0];
    expect(step('upload').match(/store-upload\.mjs/g)).toHaveLength(2);
    expect(step('upload').indexOf('--before-build')).toBeLessThan(step('upload').indexOf('"$build"; fi'));
    expect(step('archive_ios')).toContain('-archivePath "$archive"');
    for (const name of ['play', 'archive_ios']) expect(step(name)).toContain('source="$(build_source)"');
    const options = readFileSync(resolve(root, 'apps/mobile/native/upload-store-ios.plist'), 'utf8');
    expect(options).toMatch(/<key>destination<\/key>\s*<string>upload<\/string>/);
    // The repository is public: the team comes from the Mac.
    expect(options).not.toContain('teamID');
  });
});
