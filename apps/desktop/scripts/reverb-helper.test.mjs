import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, existsSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { computeHelperStamp, canReuseCachedHelper } from "./reverb-helper.mjs";

const root = new URL("../", import.meta.url);
test("macOS app bundles the source-built voice helper, not model weights", () => {
  const config = JSON.parse(readFileSync(new URL("src-tauri/tauri.macos.conf.json", root)));
  assert.deepEqual(config.bundle.externalBin, ["binaries/reverb-tts-helper", "binaries/desk-fans"]);
  assert.notEqual(config.bundle.resources?.some((p) => /gguf|pte|safetensors/.test(p)), true);
  const build = readFileSync(new URL("scripts/reverb-helper.mjs", root), "utf8");
  assert.match(build, /createHash\("sha256"\)/);
  assert.match(build, /18e1bd7e513971330432b4d0f5b217cf5237dbc1/);
  assert.match(build, /--target.*reverb-tts-helper/);
  assert.ok(config.bundle.resources.includes("binaries/reverb-third-party.txt"));
});

test("reverb-helper cache reuse requires matching input stamp, license file, and working binary", async () => {
  const stamp = await computeHelperStamp();
  assert.match(stamp, /^[0-9a-f]{64}$/);
  if (process.platform === "win32") return;
  const dir = mkdtempSync(path.join(os.tmpdir(), "desk-reverb-cache-"));
  try {
    const destination = path.join(dir, "reverb-tts-helper");
    const licensePath = path.join(dir, "reverb-third-party.txt");
    const stampPath = path.join(dir, "reverb-helper.stamp");
    writeFileSync(destination, "#!/bin/sh\necho 'desk-reverb-helper 2 (local Reverb, GGUF, Metal)'\n");
    chmodSync(destination, 0o755);
    writeFileSync(licensePath, "MIT License\n");
    writeFileSync(stampPath, `${stamp}\n`);

    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: stamp }), true);
    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: "0".repeat(64) }), false);
    writeFileSync(licensePath, "incomplete notice\n");
    assert.equal(await canReuseCachedHelper({ destination, licensePath, stampPath, expectedStamp: stamp }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("source adapter accepts stdin and explicit WAV output, never system synthesis", () => {
  const source = readFileSync(new URL("src-tauri/reverb-helper/main.cpp", root), "utf8");
  assert.match(source, /--stdin/);
  assert.match(source, /--output/);
  assert.match(source, /ReverbRuntime/);
  const runtime = readFileSync(new URL("src-tauri/reverb-helper/runtime.cpp", root), "utf8");
  assert.match(runtime, /mtmd_helper::gen_audio/);
  assert.doesNotMatch(source, /say -v|\/usr\/bin\/say|system\(/);
});

const helper = process.env.DESK_REVERB_TEST_HELPER;
test.skipIf(!helper)("built helper has licenses and rejects invalid input before inference", () => {
  const run = (args, input = "") => spawnSync(helper, args, { input, encoding: "utf8", timeout: 5000 });
  assert.match(run(["--version"]).stdout, /local Reverb, GGUF, Metal/);
  assert.match(run(["--license"]).stdout, /Copyright.*ggml authors/);
  for (const input of ["", "\0", "x".repeat(8001)]) {
    const result = run(["--model-dir", "/unavailable-model-fixture", "--stdin"], input);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.length > 0);
  }
});

const wavPath = process.env.DESK_REVERB_TEST_WAV;
test.skipIf(!wavPath)("real generated Polish fixture is audible PCM, not an empty WAV", () => {
  const wav = readFileSync(wavPath);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  let pcm, rate, channels;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    const data = wav.subarray(offset + 8, offset + 8 + size);
    if (wav.toString("ascii", offset, offset + 4) === "fmt ") {
      assert.equal(data.readUInt16LE(0), 1);
      channels = data.readUInt16LE(2);
      rate = data.readUInt32LE(4);
      assert.equal(data.readUInt16LE(14), 16);
    } else if (wav.toString("ascii", offset, offset + 4) === "data") pcm = data;
    offset += size + 8 + size % 2;
  }
  assert.equal(rate, 24000);
  assert.equal(channels, 1);
  assert.ok(pcm.length > rate * 2);
  let sum = 0, clipping = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i) / 32768;
    sum += sample * sample;
    if (Math.abs(sample) > 0.999) clipping++;
  }
  assert.ok(Math.sqrt(sum / (pcm.length / 2)) > 0.001);
  assert.ok(clipping / (pcm.length / 2) < 0.01);
});

const models = process.env.DESK_REVERB_TEST_MODELS;
const outputParent = process.env.DESK_REVERB_TEST_OUTPUT;
test.skipIf(!helper || !models || !outputParent)("persistent helper reuses one process, unloads and cancels without stale audio", async () => {
  const directory = mkdtempSync(path.join(outputParent, "session-"));
  const child = spawn(helper, ["--serve", "--model-dir", models, "--language", "pl", "--voice", "pl_male_standard", "--output-dir", directory], { stdio: ["pipe", "pipe", "ignore"] });
  const pid = child.pid;
  const frames = [];
  const waiters = new Set();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => { frames.push(JSON.parse(line)); for (const resolve of waiters) resolve(); });
  let exited = false;
  const exit = new Promise((resolve) => child.on("exit", (code) => { exited = true; resolve(code); for (const notify of waiters) notify(); }));
  const send = (frame) => child.stdin.write(`${JSON.stringify(frame)}\n`);
  const receive = async (id, state) => {
    const deadline = Date.now() + 90_000;
    while (!frames.some((f) => f.id === id && f.state === state)) {
      assert.equal(exited, false, "helper exited");
      assert.ok(Date.now() < deadline, "helper response timeout");
      assert.equal(frames.some((f) => f.id === id && f.state === "error"), false, JSON.stringify(frames));
      await new Promise((resolve) => { const timer = setTimeout(done, 100); function done() { clearTimeout(timer); waiters.delete(done); resolve(); } waiters.add(done); });
    }
    return frames.find((f) => f.id === id && f.state === state);
  };
  try {
    const times = [];
    for (const id of [1, 2]) {
      const start = performance.now(); send({ op: "speak", id, text: "Hej desk. Projekt jest gotowy." });
      const frame = await receive(id, "ready"); times.push(Math.round(performance.now() - start));
      const wav = readFileSync(path.join(directory, frame.file));
      assert.equal(wav.toString("ascii", 0, 4), "RIFF"); assert.ok(wav.length > 1000);
      assert.equal(child.pid, pid); assert.equal(exited, false);
    }
    send({ op: "speak", id: 3, text: "Tej starej wypowiedzi nie odtwarzaj." });
    send({ op: "cancel" });
    send({ op: "speak", id: 4, text: "Nowa odpowiedź." });
    await receive(4, "ready");
    assert.equal(existsSync(path.join(directory, "3.wav")), false);
    assert.equal(child.pid, pid);
    send({ op: "unload" }); await receive(0, "unloaded");
    send({ op: "speak", id: 5, text: "Głos wrócił po przerwie." }); await receive(5, "ready");
    assert.equal(child.pid, pid);
    console.log(JSON.stringify({ helperFixture: directory, coldMs: times[0], warmMs: times[1], samePid: true }));
    child.stdin.end(); assert.equal(await exit, 0);
  } finally { lines.close(); if (!exited) child.kill("SIGTERM"); }
}, 120_000);
