import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The release step runs on a Linux runner; Windows has no /bin/bash.
describe.skipIf(process.platform === 'win32')('Android release destination', () => {
  it.each(['true', 'false', 'missing'])('uploads only to a confirmed draft (%s)', (draft) => {
    const root = mkdtempSync(join(tmpdir(), 'desk-android-draft-'));
    try {
      const workflow = readFileSync(resolve(import.meta.dirname, '../../../.github/workflows/release.yml'), 'utf8');
      const script = workflow.slice(workflow.indexOf('          DRAFT=')).trim();
      expect(script.startsWith('DRAFT=')).toBe(true);
      writeFileSync(join(root, 'gh'), `#!/bin/sh
if [ "$2" = view ]; then
  if [ "$DRAFT_RESULT" = missing ]; then exit 1; fi
  printf '%s\\n' "$DRAFT_RESULT"
else
  printf '%s\\n' "$*" >> "$TRACE"
fi
`, { mode: 0o755 });
      const run = () => execFileSync('/bin/bash', ['-e', '-c', script], {
        cwd: root,
        env: { NODE_ENV: 'test', PATH: root + ':/usr/bin:/bin', DRAFT_RESULT: draft, TRACE: join(root, 'trace'), TAG: 'fixture-tag', NAME: 'fixture.apk' },
        stdio: 'pipe',
      });
      if (draft === 'true') {
        expect(run).not.toThrow();
        expect(readFileSync(join(root, 'trace'), 'utf8')).toContain('release upload fixture-tag');
      } else {
        expect(run).toThrow();
        expect(() => readFileSync(join(root, 'trace'))).toThrow();
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
