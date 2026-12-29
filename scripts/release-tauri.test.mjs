import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractTargetTriple, nativeBundleConfig, releaseConfig, requireSttHelper, requireZonos3Helper } from "./release-tauri.mjs";
import { stripNativeCpuFlags } from "../apps/desktop/scripts/stt-helper.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));

test("Windows prerelease uses NSIS and preserves signing settings", () => {
  const { bundle } = releaseConfig({
    platform: "win32",
    version: "2.0.0-alpha.2",
    updaterEnabled: true,
    thumbprint: "test-thumbprint",
  });
  assert.deepEqual(bundle.targets, ["nsis"]);
  assert.equal(bundle.createUpdaterArtifacts, true);
  assert.equal(bundle.windows.certificateThumbprint, "test-thumbprint");
});

test("Windows stable releases keep both Windows installers", () => {
  const { bundle } = releaseConfig({
    platform: "win32",
    version: "2.0.0",
    updaterEnabled: false,
  });
  assert.deepEqual(bundle, { createUpdaterArtifacts: false, targets: ["nsis", "msi"] });
});

test("Linux and macOS keep their configured release targets", () => {
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(releaseConfig({ platform, version: "2.0.0-alpha.2", updaterEnabled: false }), {
      bundle: { createUpdaterArtifacts: false },
    });
  }
});

test("Linux ships each shared library in both bundle layouts", () => {
  const source = "target/release/libsherpa-onnx-c-api.so";
  const config = nativeBundleConfig("linux", new Map([["libsherpa-onnx-c-api.so", source]]));
  assert.deepEqual(config.bundle.linux, {
    deb: { files: { "usr/lib/desk2/libsherpa-onnx-c-api.so": source } },
    appimage: { files: { "usr/lib/libsherpa-onnx-c-api.so": source } },
  });
});

test("Windows puts the DLL in the installer root alongside the executable", () => {
  const source = "target/release/sherpa-bundle/sherpa-onnx-c-api.dll";
  const config = nativeBundleConfig("win32", new Map([["sherpa-onnx-c-api.dll", source]]));
  assert.deepEqual(config.bundle, {
    resources: { [source]: "sherpa-onnx-c-api.dll" },
    windows: { bundleVCRuntime: true },
  });
});

test("Linux .deb config recommends tmux and has no unused tauri.deb.conf.json", () => {
  const confPath = path.join(rootDir, "apps/desktop/src-tauri/tauri.conf.json");
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
  const deb = conf.bundle?.linux?.deb ?? {};
  assert.ok(
    Array.isArray(deb.recommends) && deb.recommends.includes("tmux"),
    "tauri.conf.json bundle.linux.deb.recommends must include tmux",
  );
  assert.equal(
    fs.existsSync(path.join(rootDir, "apps/desktop/src-tauri/tauri.deb.conf.json")),
    false,
    "unused tauri.deb.conf.json should be removed",
  );
});

test("the .deb installs next to the first Desk, which owns /usr/bin/desk and desk.png", () => {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(rootDir, "apps/desktop/src-tauri", name), "utf8"));
  const { conflicts, replaces } = read("tauri.conf.json").bundle.linux.deb;
  assert.deepEqual([conflicts, replaces], [undefined, undefined], "the first Desk must stay");
  // The icons and the menu entry take their name from it.
  assert.equal(read("tauri.linux.conf.json").mainBinaryName, "desk-2");
});

test("release workflow lists build-essential and pkg-config for Linux builds", () => {
  const workflow = fs.readFileSync(path.join(rootDir, ".github/workflows/release.yml"), "utf8");
  const installLine = workflow.split("\n").find((line) => line.includes("libwebkit2gtk-4.1-dev"));
  assert.ok(installLine, "Linux apt-get install step should exist in release.yml");
  assert.match(installLine, /\bbuild-essential\b/);
  assert.match(installLine, /\bpkg-config\b/);
});

test("release build fails with a clear message when desk-stt-helper sidecar is missing across platforms and targets", () => {
  const emptyDir = fs.mkdtempSync(path.join(rootDir, ".voice-work-release-test-"));
  try {
    assert.throws(
      () => requireSttHelper(emptyDir, "darwin", "arm64"),
      /Release build requires the TinyASR sidecar.*desk-stt-helper-aarch64-apple-darwin/,
    );
    assert.throws(
      () => requireSttHelper(emptyDir, "win32", "x64"),
      /desk-stt-helper-x86_64-pc-windows-msvc\.exe/,
    );
    assert.throws(
      () => requireSttHelper(emptyDir, "win32", "arm64"),
      /desk-stt-helper-aarch64-pc-windows-msvc\.exe/,
    );
    assert.throws(
      () => requireSttHelper(emptyDir, "linux", "x64"),
      /desk-stt-helper-x86_64-unknown-linux-gnu/,
    );
    assert.throws(
      () => requireSttHelper(emptyDir, "linux", "arm64"),
      /desk-stt-helper-aarch64-unknown-linux-gnu/,
    );
    assert.equal(
      extractTargetTriple(["--target", "aarch64-pc-windows-msvc"], "win32", "x64"),
      "aarch64-pc-windows-msvc",
    );
    assert.equal(
      stripNativeCpuFlags("-C target-cpu=native -C link-arg=-s -Ctarget-cpu=native"),
      "-C link-arg=-s",
    );
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("tauri.stt.conf.json uses object resources so Windows DLL bundle resources merge without dropping notices", () => {
  const sttConf = JSON.parse(
    fs.readFileSync(path.join(rootDir, "apps/desktop/src-tauri/tauri.stt.conf.json"), "utf8"),
  );
  assert.deepEqual(sttConf.bundle?.externalBin, ["binaries/desk-stt-helper", "binaries/zonos3-tts-helper"]);
  assert.equal(Array.isArray(sttConf.bundle?.resources), false);
  assert.equal(sttConf.bundle?.resources?.["binaries/stt-third-party.txt"], "stt-third-party.txt");
  assert.equal(sttConf.bundle?.resources?.["binaries/zonos3-third-party.txt"], "zonos3-third-party.txt");

  const emptyDir = fs.mkdtempSync(path.join(rootDir, ".voice-work-zonos3-release-test-"));
  try {
    assert.throws(
      () => requireZonos3Helper(emptyDir, "darwin", "arm64"),
      /ZONOS3-Mini sidecar.*zonos3-tts-helper-aarch64-apple-darwin/,
    );
    assert.throws(
      () => requireZonos3Helper(emptyDir, "win32", "x64"),
      /zonos3-tts-helper-x86_64-pc-windows-msvc\.exe/,
    );
    assert.throws(
      () => requireZonos3Helper(emptyDir, "linux", "x64"),
      /zonos3-tts-helper-x86_64-unknown-linux-gnu/,
    );
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
