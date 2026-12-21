// Build a standalone, statically linked helper from pinned, verified source.
// No weights, credentials, application installation or microphone access here.
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile, copyFile, chmod } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const pin = "18e1bd7e513971330432b4d0f5b217cf5237dbc1";
const digest = "9be05b083310ced880e79c4da748f472eb82b8d22a8066b97cc9c0e3ddb42e30";
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "../..");
const scratch = path.join(root, ".voice-work/upstream");
const archive = path.join(scratch, "llama.tar.gz");
const source = path.join(scratch, `llama.cpp-${pin}`);
const build = path.join(root, ".voice-work/helper-build");

function run(program, args) {
  const out = spawnSync(program, args, { stdio: "inherit", cwd: root });
  if (out.error) throw out.error;
  if (out.status !== 0) throw new Error(`${program} failed (${out.status})`);
}

if (process.platform !== "darwin") {
  console.log("Reverb sidecar: this build uses the explicitly labelled system voice fallback.");
} else {
  await mkdir(scratch, { recursive: true });
  let bytes = await readFile(archive).catch(() => null);
  if (!bytes) {
    const response = await fetch(`https://codeload.github.com/ggml-org/llama.cpp/tar.gz/${pin}`, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Runtime source HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Runtime source SHA-256 mismatch");
  await writeFile(archive, bytes);
  run("tar", ["-xzf", archive, "-C", scratch]);
  run("cmake", ["-S", path.join(desktop, "src-tauri/reverb-helper"), "-B", build,
    `-DREVERB_RUNTIME_SOURCE=${source}`, "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0"]);
  run("cmake", ["--build", build, "--config", "Release", "--target", "reverb-tts-helper", "-j", "4"]);
  const triple = process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  const destination = path.join(desktop, "src-tauri/binaries", `reverb-tts-helper-${triple}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(path.join(build, "reverb-tts-helper"), destination);
  await chmod(destination, 0o755);
  run(destination, ["--version"]);
  const notices = spawnSync(destination, ["--license"], { encoding: "utf8" });
  if (notices.status !== 0 || !notices.stdout.includes("MIT License")) throw new Error("Runtime license notices missing");
  await writeFile(path.join(path.dirname(destination), "reverb-third-party.txt"), notices.stdout);
  console.log(`Built ${destination}; models are not bundled.`);
}
