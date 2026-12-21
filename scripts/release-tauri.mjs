import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const desktopDir = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
const tauriDir = path.join(desktopDir, "src-tauri");
const releaseDir = "target/release";

export function releaseConfig({ platform, version, updaterEnabled, thumbprint }) {
  const bundle = { createUpdaterArtifacts: updaterEnabled };
  if (platform === "win32") {
    bundle.targets = version.includes("-") ? ["nsis"] : ["nsis", "msi"];
    if (thumbprint) {
      bundle.windows = {
        certificateThumbprint: thumbprint,
        digestAlgorithm: "sha256",
        timestampUrl: "https://timestamp.digicert.com",
      };
    }
  }
  return { bundle };
}

export function nativeBundleConfig(platform, libraries) {
  if (platform === "win32") {
    const resources = Object.fromEntries([...libraries].map(([name, source]) => [source, name]));
    return { bundle: { resources, windows: { bundleVCRuntime: true } } };
  }
  const files = (directory) =>
    Object.fromEntries([...libraries].map(([name, source]) => [`${directory}/${name}`, source]));
  return {
    bundle: {
      linux: {
        deb: { files: files("usr/lib/desk2") },
        appimage: { files: files("usr/lib") },
      },
    },
  };
}

function findSherpaLibraries(platform) {
  const pattern = platform === "win32"
    ? /^(sherpa-onnx-|onnxruntime).*\.dll$/
    : /^(libsherpa-onnx-|libonnxruntime).*\.so(\..+)?$/;
  const required = platform === "win32"
    ? ["sherpa-onnx-c-api.dll", "onnxruntime.dll"]
    : ["libsherpa-onnx-c-api.so", "libonnxruntime.so"];
  const libraries = new Map();
  for (const directory of [releaseDir, `${releaseDir}/deps`]) {
    for (const name of fs.readdirSync(path.join(tauriDir, directory)).sort()) {
      if (pattern.test(name) && !libraries.has(name)) libraries.set(name, `${directory}/${name}`);
    }
  }
  const missing = required.filter((name) => !libraries.has(name));
  if (missing.length) {
    throw new Error(`Missing sherpa-onnx libraries in ${releaseDir} or deps: ${missing.join(", ")}`);
  }
  return libraries;
}

function runTauri(args, env = process.env) {
  const result = spawnSync(process.execPath, ["scripts/tauri.mjs", ...args], {
    cwd: desktopDir,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function buildAndBundle(platform, args) {
  // tauri-build reads resources during compilation. Run Cargo first so Windows
  // can add the downloaded DLLs as resources only when generating installers.
  runTauri(["build", ...args, "--no-bundle"]);
  const libraries = findSherpaLibraries(platform);
  if (platform === "win32") {
    // The bundler may sign these DLLs. Stage copies to leave sherpa-rs's
    // hardlinks to its download cache alone.
    const directory = `${releaseDir}/sherpa-bundle`;
    fs.mkdirSync(path.join(tauriDir, directory), { recursive: true });
    for (const [name, source] of libraries) {
      const staged = `${directory}/${name}`;
      fs.copyFileSync(path.join(tauriDir, source), path.join(tauriDir, staged));
      libraries.set(name, staged);
    }
  }

  const bundleArgs = ["bundle", ...args, "--config", JSON.stringify(nativeBundleConfig(platform, libraries))];
  if (platform === "linux") {
    // The Rust release profile already strips Desk. Preserve the prebuilt
    // libraries and show linuxdeploy's diagnostics if bundling fails.
    runTauri([...bundleArgs, "--verbose"], { ...process.env, NO_STRIP: "true" });
  } else {
    runTauri(bundleArgs);
  }
}

function main([command, ...args], env) {
  if (command === "config") {
    const config = releaseConfig({
      platform: process.platform,
      version: env.RELEASE_VERSION,
      updaterEnabled: env.UPDATER_ENABLED === "true",
      thumbprint: env.WIN_THUMBPRINT,
    });
    const output = path.join(env.RUNNER_TEMP, "tauri-release-config.json");
    fs.writeFileSync(output, JSON.stringify(config, null, 2));
    const actionArgs = [env.BASE_ARGS?.trim(), "--config", output.replace(/\\/g, "/")].filter(Boolean);
    fs.appendFileSync(env.GITHUB_OUTPUT, `args=${actionArgs.join(" ")}\n`);
  } else if (command === "build" && ["win32", "linux"].includes(process.platform)) {
    buildAndBundle(process.platform, args);
  } else {
    throw new Error(`Unsupported release command "${command}" on ${process.platform}.`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2), process.env);
}
