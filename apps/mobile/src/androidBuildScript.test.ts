import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, {recursive:true,force:true})));
function fixture() {
  const root = mkdtempSync(resolve(tmpdir(), 'desk-android-build-')); roots.push(root);
  mkdirSync(resolve(root, 'native/desk-iroh'), {recursive:true});
  mkdirSync(resolve(root, 'bin'));
  const script = resolve(root, 'native/build-android.sh');
  copyFileSync(resolve(import.meta.dirname, '../native/build-android.sh'), script);
  writeFileSync(resolve(root, 'bin/cargo'), `#!/bin/sh
if [ "$2" = "--version" ]; then exit 0; fi
printf '%s\\n' "$*" >> "$TRACE"
case "$3" in
  arm64-v8a) triple=aarch64-linux-android ;;
  x86_64) triple=x86_64-linux-android ;;
  *) exit 44 ;;
esac
mkdir -p "$CARGO_TARGET_DIR/$triple/release"
printf 'fixture archive' > "$CARGO_TARGET_DIR/$triple/release/libdesk_iroh.a"
`, {mode:0o755});
  const env = {...process.env, PATH:resolve(root,'bin')+':'+process.env.PATH, TRACE:resolve(root,'trace'), ANDROID_NDK_HOME:root, CARGO_TARGET_DIR:resolve(root,'target')};
  return {root, script, env};
}
describe('NDK build orchestration', () => {
  it('builds/copies both explicit ABIs with a locked dependency graph', () => {
    const {root,script,env} = fixture();
    execFileSync('bash',[script],{env});
    const trace = readFileSync(resolve(root,'trace'),'utf8');
    expect(trace).toContain('--target arm64-v8a --platform 24 build --locked --release');
    expect(trace).toContain('--target x86_64 --platform 24 build --locked --release');
    for (const abi of ['arm64-v8a','x86_64']) {
      expect(readFileSync(resolve(root,'modules/desk-iroh/android/rustlibs',abi,'libdesk_iroh.a'),'utf8')).toBe('fixture archive');
    }
  });
  it('does not silently ship a missing architecture', () => {
    const {script,env}=fixture();
    expect(() => execFileSync('bash',[script,'armeabi-v7a'],{env,stdio:'pipe'})).toThrow();
  });
});
