import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { buildCommand, SERVE_TARGETS, serveFilesCurrent } from "./serve-helper.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("the server files count as current only when all four are there and come from this source", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "desk-serve-files-"));
  try {
    writeFileSync(path.join(dir, "stamp"), "abc\n");
    const names = Object.keys(SERVE_TARGETS);
    for (const name of names.slice(1)) writeFileSync(path.join(dir, name), "x");
    assert.equal(serveFilesCurrent(dir, "abc"), false);
    writeFileSync(path.join(dir, names[0]), "x");
    assert.equal(serveFilesCurrent(dir, "abc"), true);
    assert.equal(serveFilesCurrent(dir, "newer source"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only the macOS servers on Linux need zig", () => {
  assert.equal(buildCommand("aarch64-apple-darwin", "linux"), "zigbuild");
  assert.equal(buildCommand("x86_64-unknown-linux-musl", "linux"), "build");
  assert.equal(buildCommand("aarch64-apple-darwin", "darwin"), "build");
});

// Desk 2.0.0 to 2.0.19 went out without the server, and "Dodaj serwer" ended with an error for everybody.
test("no release can go out without the server files", () => {
  const release = read("../../../.github/workflows/release.yml");
  assert.match(release, /needs: \[serve, draft\]/);
  assert.match(release, /serve-helper\.mjs --check/);
  // Machines with macOS run out on GitHub, and Windows and Linux would wait for one.
  assert.match(release, /\n  serve:\n[^]*?runs-on: ubuntu-24\.04\n[^]*?\n  release:\n/);
  assert.match(read("../../../scripts/release-mac.mjs"), /serve-helper\.mjs"\]/);
  assert.match(read("../src-tauri/tauri.conf.json"), /serve-helper\.mjs --optional/);
  const embedded = read("../src-tauri/build.rs");
  for (const name of Object.keys(SERVE_TARGETS)) assert.ok(embedded.includes(`"${name}"`), name);
});
