import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../../scripts/publish-mobile.sh');

// The release step runs on a Linux runner; Windows has no /bin/bash.
describe.skipIf(process.platform === 'win32')('release of the phone apps', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'desk-mobile-draft-'));
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'fixture.apk'), '');
    writeFileSync(join(root, 'gh'), `#!/bin/sh
if [ "$2" = view ]; then
  if [ "$DRAFT_RESULT" = missing ]; then exit 1; fi
  printf '%s\\n' "$DRAFT_RESULT"
else
  printf '%s\\n' "$*" >> "$TRACE"
fi
`, { mode: 0o755 });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const publish = (draft: string) => execFileSync('/bin/bash', [script, 'mobile-v1.2.3', 'out', 'notes.md'], {
    cwd: root,
    env: { NODE_ENV: 'test', PATH: root + ':/usr/bin:/bin', DRAFT_RESULT: draft, TRACE: join(root, 'trace'), GITHUB_SHA: 'abc' },
    stdio: 'pipe',
  });
  const calls = () => readFileSync(join(root, 'trace'), 'utf8').trim().split('\n');

  it('adds the apps to a draft that waits', () => {
    publish('true');
    expect(calls()).toEqual(['release upload mobile-v1.2.3 out/fixture.apk --clobber']);
  });

  it('starts a draft of its own, which never becomes the latest release of the desktop app', () => {
    publish('missing');
    const [create, upload] = calls();
    expect(create).toContain('release create mobile-v1.2.3 --draft --prerelease --target abc --title desk mobile v1.2.3');
    expect(upload).toContain('release upload mobile-v1.2.3');
  });

  it('never changes a published release', () => {
    expect(() => publish('false')).toThrow();
    expect(calls).toThrow();
  });
});
