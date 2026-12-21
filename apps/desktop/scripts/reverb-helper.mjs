// Build a standalone, statically linked helper from pinned, verified source.
// No weights, credentials, application installation or microphone access here.
import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, writeFile, copyFile, chmod } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const pin = "18e1bd7e513971330432b4d0f5b217cf5237dbc1";
const digest = "9be05b083310ced880e79c4da748f472eb82b8d22a8066b97cc9c0e3ddb42e30";
const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = path.resolve(desktop, "../..");
const helperSrc = path.join(desktop, "src-tauri/reverb-helper");
const scratch = path.join(root, ".voice-work/upstream");
const archive = path.join(scratch, "llama.tar.gz");
const source = path.join(scratch, `llama.cpp-${pin}`);
const build = path.join(root, ".voice-work/helper-build");

function run(program, args) {
  const out = spawnSync(program, args, { stdio: "inherit", cwd: root });
  if (out.error) throw out.error;
  if (out.status !== 0) throw new Error(`${program} failed (${out.status})`);
}

async function collectFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

export async function computeHelperStamp(scriptPath = fileURLToPath(import.meta.url), srcDir = helperSrc) {
  const hash = createHash("sha256");
  hash.update(`pin:${pin}\ndigest:${digest}\n`);
  const files = [scriptPath, ...(await collectFiles(srcDir))];
  for (const file of files) {
    hash.update(path.relative(root, file).replace(/\\/g, "/"));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export async function canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp }) {
  const savedStamp = await readFile(stampPath, "utf8").catch(() => null);
  if (!savedStamp || savedStamp.trim() !== expectedStamp) return false;
  const notices = await readFile(licensePath, "utf8").catch(() => null);
  if (!notices || !notices.includes("MIT License")) return false;
  await chmod(destination, 0o755).catch(() => {});
  const probe = spawnSync(destination, ["--version"], { encoding: "utf8", timeout: 5000 });
  return probe.status === 0 && typeof probe.stdout === "string" && probe.stdout.includes("desk-reverb-helper");
}

async function main() {
  if (process.platform !== "darwin") {
    console.log("Reverb sidecar: this build uses the explicitly labelled system voice fallback.");
    return;
  }

  const triple = process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  const destination = path.join(desktop, "src-tauri/binaries", `reverb-tts-helper-${triple}`);
  const licensePath = path.join(path.dirname(destination), "reverb-third-party.txt");
  const stampPath = path.join(root, ".voice-work", `reverb-helper-${triple}.stamp`);
  const expectedStamp = await computeHelperStamp();
  const force = process.argv.includes("--force");

  if (!force && (await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp }))) {
    console.log(`Reusing cached ${destination} (${expectedStamp.slice(0, 12)}); models are not bundled.`);
    return;
  }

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
  run("cmake", ["-S", helperSrc, "-B", build,
    `-DREVERB_RUNTIME_SOURCE=${source}`, "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0"]);
  const jobs = String(Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length));
  run("cmake", ["--build", build, "--config", "Release", "--target", "reverb-tts-helper", "-j", jobs]);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(path.join(build, "reverb-tts-helper"), destination);
  await chmod(destination, 0o755);
  run(destination, ["--version"]);
  const notices = spawnSync(destination, ["--license"], { encoding: "utf8" });
  if (notices.status !== 0 || !notices.stdout.includes("MIT License")) throw new Error("Runtime license notices missing");
  await writeFile(licensePath, notices.stdout);
  await mkdir(path.dirname(stampPath), { recursive: true });
  await writeFile(stampPath, `${expectedStamp}\n`);
  console.log(`Built ${destination}; models are not bundled.`);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  await main();
}
