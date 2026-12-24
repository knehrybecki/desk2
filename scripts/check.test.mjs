import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { importGraph, nearestBase, plan, reach, rustIncludes } from "./check.mjs";

const ts = createRequire(import.meta.url)("typescript");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const D = "apps/desktop/src";
const RUST = "apps/desktop/src-tauri";

const code = {
  [`${D}/lib/money.ts`]: "export const tax = 1;",
  [`${D}/lib/money.test.ts`]: 'import { tax } from "./money";',
  [`${D}/lib/other.ts`]: "export const other = 1;",
  [`${D}/lib/other.test.ts`]: 'import { other } from "@/lib/other";',
  [`${D}/screens/cart.tsx`]: 'import { tax } from "@/lib/money"; import page from "./cart.tpl.html?raw"; const later = () => import("./slow");',
  [`${D}/screens/cart.tpl.html`]: "<p></p>",
  [`${D}/screens/slow.ts`]: "export default 1;",
  [`${D}/screens/cart.test.tsx`]: 'import { cart } from "./cart";',
  [`${D}/guard.test.ts`]: 'import { readFileSync } from "node:fs";',
  [`${D}/style.css`]: "p {}",
  "apps/mobile/src/pair.ts": 'import type { Pair } from "@desk2/protocol";',
  "apps/mobile/src/pair.test.ts": 'import { pair } from "./pair"; import { upload } from "../../../scripts/upload.mjs";',
  "apps/mobile/src/plain.test.ts": 'import { it } from "vitest";',
  "scripts/upload.mjs": "export const upload = 1;",
  "scripts/upload.d.mts": "export const upload: number;",
  "packages/protocol/src/index.ts": "export interface Pair {}",
  [`${RUST}/src/lib.rs`]: 'include_str!("../../../../CHANGELOG.md"); include_str!("../../../../eval/cases.jsonl"); include_str!("own.txt"); concat!(env!("CARGO_MANIFEST_DIR"), "/../../../scripts/upload.mjs"); dir.join("../../../docs/play.md")',
  [`${RUST}/src/own.txt`]: "",
  [`${RUST}/fans-helper/main.rs`]: "",
  "apps/serve/src/main.rs": "",
  "CHANGELOG.md": "", "eval/cases.jsonl": "", "docs/a.md": "",
};
const steps = (changed, more = {}, platform = "darwin") => {
  const all = { ...code, ...more };
  const files = Object.keys(all).filter((f) => all[f] !== null);
  const read = (f) => all[f];
  return Object.fromEntries(plan({ changed, files, graph: importGraph(files, read, ts), includes: rustIncludes(files, read), platform })
    .map((s) => [s.id, s.tests?.map((t) => path.basename(t)) ?? "all"]));
};

test("a change runs the tests that import it, directly or not, and those that read files", () => {
  assert.deepEqual(steps([`${D}/lib/money.ts`]), {
    versions: "all", "test:scripts": "all", "types:desktop": "all", "test:desktop": ["money.test.ts", "cart.test.tsx", "guard.test.ts"],
  });
  for (const file of ["cart.tpl.html", "slow.ts"]) assert.deepEqual(steps([`${D}/screens/${file}`])["test:desktop"], ["cart.test.tsx", "guard.test.ts"], file);
  assert.deepEqual(steps([`${D}/lib/other.test.ts`])["test:desktop"], ["other.test.ts", "guard.test.ts"]);
});

test("a script that the phone imports runs the tests and types of the phone", () => {
  const got = steps(["scripts/upload.d.mts"]);
  assert.deepEqual([got["test:mobile"], got["types:mobile"], got["types:desktop"]], [["pair.test.ts"], "all", undefined]);
});

test("Rust runs only for Rust and for what is compiled into it", () => {
  const rust = (changed) => Object.keys(steps(changed)).filter((id) => id.startsWith("rust:"));
  assert.deepEqual(rust([`${D}/lib/money.ts`]), []);
  assert.deepEqual(rust(["CHANGELOG.md", "docs/a.md"]), []);
  assert.deepEqual(rust([`${RUST}/src/lib.rs`]), ["rust:desktop"]);
  for (const file of ["eval/cases.jsonl", "scripts/upload.mjs", "docs/play.md"]) assert.deepEqual(rust([file]), ["rust:desktop"], file);
  assert.deepEqual(rust([`${RUST}/fans-helper/main.rs`]), ["rust:fans"]);
  assert.deepEqual(rust(["apps/serve/src/main.rs"]), ["rust:serve"]);
  // The interface tests that read files look at the Rust sources too.
  assert.deepEqual(steps([`${RUST}/src/lib.rs`])["test:desktop"], ["guard.test.ts"]);
});

test("a changelog that a Rust test reads counts for Rust", () => {
  assert.equal(steps(["CHANGELOG.md"], { [`${RUST}/src/lib.rs`]: `${code[`${RUST}/src/lib.rs`]} // CHANGELOG.md` })["rust:desktop"], "all");
});

test("shared files, unknown files and imports that lead nowhere run everything", () => {
  const everything = Object.keys(steps(null));
  assert.ok(["types:protocol", "types:mobile", "test:desktop", "build:web", "rust:desktop", "rust:serve", "gradle"].every((id) => everything.includes(id)));
  for (const file of ["pnpm-lock.yaml", "apps/desktop/package.json", "apps/desktop/tsconfig.json", "apps/mobile/vitest.config.ts", "packages/protocol/src/index.ts",
    `${RUST}/Cargo.lock`, "patches/a.patch", "scripts/check.mjs", "something/new.txt"]) {
    assert.deepEqual(steps([file]), steps(null), file);
  }
  assert.deepEqual(steps([`${D}/lib/money.ts`], { [`${D}/lib/money.ts`]: null }), steps(null), "a deleted file that is still imported");
});

test("a file that nobody imports runs all tests of its app", () => {
  assert.equal(steps([`${D}/style.css`])["test:desktop"], "all");
  assert.equal(steps(["apps/mobile/app.json"])["test:mobile"], "all");
});

test("no change needs no checks, and each system gets its own", () => {
  assert.deepEqual(steps([]), {});
  assert.equal(steps(null, {}, "linux")["rust:fans"], undefined);
  assert.equal(steps(null, {}, "win32")["rust:serve"], undefined);
});

test("reach goes round a circle of imports", () => {
  assert.deepEqual([...reach(["a"], new Map([["a", new Set(["b"])], ["b", new Set(["a"])]]))], ["a", "b"]);
});

test("the base is the release or main with the fewest own commits after it, never the branch itself", () => {
  const ahead = { "release/1": 9, "release/2": 2, main: 30 };
  const run = (own) => (args) => {
    if (args[0] === "rev-parse") return own;
    if (args[0] === "for-each-ref") return "release/1\nrelease/2\nmain\npublic/main\npublic/feat/x";
    if (args[0] === "merge-base") return ahead[args[2]] === undefined ? "" : `base-${args[2]}`;
    return String(ahead[args[2].replace(/^base-|\.\.HEAD$/g, "")]);
  };
  assert.equal(nearestBase(run("feat/x")).ref, "release/2");
  assert.equal(nearestBase(run("release/2")).ref, "release/1");
  assert.equal(nearestBase(() => ""), null);
});

test("what passed is not repeated on the same code, in any worktree; a failure is", { skip: process.platform === "win32" }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "desk-check-test-")));
  try {
    const [one, two, bin, log] = ["one", "two", "bin", "log"].map((n) => path.join(tmp, n));
    const write = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    const git = (dir, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\necho "$2" >> "${log}"\n! grep -q broken "${one}/${D}/a.ts" "$PWD/src/a.ts"\n`, { mode: 0o755 });
    write(one, ".gitignore", "node_modules\n");
    write(one, "package.json", "{}");
    write(one, "scripts/check.mjs", fs.readFileSync(path.join(ROOT, "scripts/check.mjs"), "utf8"));
    write(one, "scripts/check-versions.mjs", "");
    write(one, "scripts/check-manager.mjs", "");
    write(one, "site/build.mjs", "");
    write(one, "apps/mobile/src/b.ts", "");
    write(one, `${D}/a.ts`, "export const a = 1;");
    write(one, `${D}/a.test.ts`, 'import { a } from "./a";');
    git(one, "init", "-q", "-b", "main");
    git(one, "add", "-A");
    git(one, "commit", "-qm", "start");
    git(one, "checkout", "-qb", "feat/x");
    git(one, "worktree", "add", "-q", "-b", "feat/y", two);
    for (const dir of [one, two]) fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    let session = 0;
    const check = (dir, ...args) => {
      fs.writeFileSync(log, "");
      const r = spawnSync("node", ["scripts/check.mjs", ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DESK_SLUG: `session-${session++}` } });
      return { code: r.status, out: r.stdout + r.stderr, ran: fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).sort() };
    };

    assert.match(check(one).out, /Nothing changed/);
    write(one, `${D}/a.ts`, "export const a = 2;");
    const first = check(one);
    assert.deepEqual([first.code, first.ran], [0, ["tsc", "vitest"]], first.out);
    const again = check(one);
    assert.deepEqual([again.code, again.ran], [0, []], again.out);
    assert.match(again.out, /test:desktop: passed \d{4}-\d\d-\d\d \d\d:\d\d in .*\/one \(feat\/x, /);
    // The same code, committed, in another worktree.
    write(two, `${D}/a.ts`, "export const a = 2;");
    git(two, "commit", "-qam", "the same");
    assert.deepEqual(check(two).ran, []);
    assert.deepEqual(check(two, "--force").ran, ["tsc", "vitest"]);

    write(one, `${D}/a.ts`, "broken");
    for (let i = 0; i < 2; i++) {
      const failed = check(one);
      assert.deepEqual([failed.code, failed.ran], [1, ["tsc", "vitest"]], failed.out);
    }
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: one, encoding: "utf8" }).trim(), `M ${D}/a.ts`, "the index is left alone");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
