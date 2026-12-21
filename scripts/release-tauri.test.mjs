import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeBundleConfig, releaseConfig } from "./release-tauri.mjs";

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
