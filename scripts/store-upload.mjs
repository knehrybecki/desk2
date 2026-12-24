// Sends one finished phone build to its store. release-mobile.sh play-upload and testflight-upload call it:
//   store-upload.mjs play|testflight <file> [--dry-run] [--track internal] [--draft] [--before-build]
// The key of Google Play never goes to the output, to an error or to the repository.
import { execFileSync } from "node:child_process";
import { createHash, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "https://oauth2.googleapis.com/token";
const NO_KEY = `There is no key for Google Play. Set it up once (docs/RELEASE.md, "Konto usługi Google"):
  1. a service account in Google Cloud with the Google Play Android Developer API turned on
  2. its e-mail invited in Play Console, for this app only, to release to testing tracks
  3. its JSON key in the keychain (desk-play), or DESK_PLAY_KEY_FILE with a file outside every repository`;

/** The numbers sent by hand before this script kept its own record. */
export const SENT_BEFORE = { play: 364, testflight: 364 };

/** Prints neither the arguments nor the output of a command that failed, only what it said about the error. */
function runCommand(command, args, { show = false, ...options } = {}) {
  try {
    return execFileSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"], ...options });
  } catch (e) {
    throw new Error(`${command} failed${e.stderr?.length ? `: ${String(e.stderr).trim()}` : ""}`);
  }
}

export function readOptions(args) {
  const [store, file, ...rest] = args;
  if (!["play", "testflight"].includes(store) || !file || file.startsWith("--")) throw new Error("Use: store-upload.mjs play|testflight <file> [--dry-run]");
  const options = { store, file, dryRun: false, beforeBuild: false, draft: false };
  while (rest.length) {
    const option = rest.shift();
    if (option === "--dry-run") options.dryRun = true;
    else if (option === "--before-build") options.beforeBuild = true;
    else if (option === "--draft" && store === "play") options.draft = true;
    else if (option === "--track" && store === "play") {
      const track = rest.shift();
      if (track !== "internal") throw new Error(`Only the internal track is allowed, not "${track ?? ""}". Any other one needs the owner and Play Console.`);
    } else throw new Error(`Unknown option ${option}`);
  }
  return options;
}

/** The commit that is sent. Without a clean worktree nobody could tell what is in the build. */
export function cleanCommit(run) {
  if (run("git", ["status", "--porcelain"]).trim()) throw new Error("The worktree has changes. Commit them and build again.");
  return run("git", ["rev-parse", "HEAD"]).trim();
}

/** Kept outside the worktree, which goes away after the work. */
const recordFile = (env) => env.DESK_RELEASE_RECORD || join(homedir(), ".desk-release", "sent.json");

export function lastSent(store, env) {
  const file = recordFile(env);
  if (!existsSync(file)) return SENT_BEFORE[store];
  let sent;
  try {
    sent = JSON.parse(readFileSync(file, "utf8"))[store] ?? 0;
  } catch {}
  if (!Number.isInteger(sent)) throw new Error(`${file} cannot be read, so the last number sent is not known`);
  return Math.max(sent, SENT_BEFORE[store]);
}

export function recordSent(store, number, env) {
  const file = recordFile(env);
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...all, [store]: number }, null, 2)}\n`);
}

export function checkNumber(number, sent, where) {
  if (!Number.isInteger(number) || number < 1) throw new Error("DESK_BUILD_NUMBER must be a whole number");
  if (number <= sent) throw new Error(`Build ${number} is not greater than ${sent}, already sent (${where}). Set a greater DESK_BUILD_NUMBER.`);
}

export function checkBuild(build, wanted) {
  for (const [key, name] of [["id", "identifier"], ["version", "version"], ["number", "build number"]]) {
    if (build[key] !== wanted[key]) throw new Error(`The ${name} in the file is ${build[key] || "missing"}, not ${wanted[key]}. Build it again.`);
  }
}

/** The fields of one protobuf message: [number, value]. The manifest in an AAB is in this format, not in XML. */
function fields(bytes) {
  const found = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let factor = 1; ; factor *= 128) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error("The manifest of the AAB is cut off");
      value += (byte & 127) * factor;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const type = tag % 8;
    if (type === 0) found.push([Math.floor(tag / 8), varint()]);
    else if (type === 1) at += 8;
    else if (type === 5) at += 4;
    else if (type === 2) {
      const end = varint() + at;
      if (end > bytes.length) throw new Error("The manifest of the AAB is cut off");
      found.push([Math.floor(tag / 8), bytes.subarray(at, end)]);
      at = end;
    } else throw new Error("The manifest of the AAB cannot be read");
  }
  return found;
}

/** aapt.pb.XmlNode: element = 1; XmlElement: attribute = 4; XmlAttribute: name = 2, value = 3. */
export function readBundleManifest(bytes) {
  const one = (message, number) => message.find(([n]) => n === number)?.[1];
  const values = {};
  for (const [number, attribute] of fields(one(fields(bytes), 1) ?? Buffer.alloc(0))) {
    if (number !== 4) continue;
    const parts = fields(attribute);
    values[String(one(parts, 2) ?? "")] = String(one(parts, 3) ?? "");
  }
  return { id: values.package, version: values.versionName, number: Number(values.versionCode) };
}

function checkBundle(file, wanted, run, env) {
  checkBuild(readBundleManifest(run("unzip", ["-p", file, "base/manifest/AndroidManifest.xml"], { encoding: "buffer" })), wanted);
  const java = env.JAVA_HOME || "/Applications/Android Studio.app/Contents/jbr/Contents/Home";
  const signed = run(join(java, "bin/jarsigner"), ["-verify", "-verbose:summary", "-certs", file]);
  if (!signed.includes("jar verified") || signed.includes("CN=Android Debug")) throw new Error("The AAB does not have the private key");
}

function checkArchive(archive, wanted, run, env) {
  const app = join(archive, "Products/Applications/Desk.app");
  const value = (key) => run("plutil", ["-extract", key, "raw", "-o", "-", join(app, "Info.plist")]).trim();
  checkBuild({ id: value("CFBundleIdentifier"), version: value("CFBundleShortVersionString"), number: Number(value("CFBundleVersion")) }, wanted);
  if (!/^[A-Z0-9]{10}$/.test(env.DESK_APPLE_TEAM ?? "")) throw new Error("Set DESK_APPLE_TEAM to one team");
  run("codesign", ["--verify", "--deep", "--strict", `-R=anchor apple generic and certificate leaf[subject.OU] = "${env.DESK_APPLE_TEAM}"`, app]);
}

/** From DESK_PLAY_KEY_FILE or from the keychain, there as base64: the keychain gives text of many lines back as hex. */
export function playKey(env, run) {
  let text;
  if (env.DESK_PLAY_KEY_FILE) {
    if (!existsSync(env.DESK_PLAY_KEY_FILE)) throw new Error("DESK_PLAY_KEY_FILE names a file that does not exist");
    const file = realpathSync(env.DESK_PLAY_KEY_FILE);
    let repository = true;
    try {
      run("git", ["-C", dirname(file), "rev-parse", "--git-dir"]);
    } catch {
      repository = false;
    }
    if (repository) throw new Error("DESK_PLAY_KEY_FILE is inside a repository. Keep the key outside of it.");
    text = readFileSync(file, "utf8");
  } else {
    try {
      text = run("security", ["find-generic-password", "-s", "desk-play", "-a", "desk", "-w"]);
    } catch {
      throw new Error(NO_KEY);
    }
  }
  let key;
  try {
    key = JSON.parse(text.trim().startsWith("{") ? text : Buffer.from(text, "base64").toString());
  } catch {} // The error of JSON.parse quotes the text, here the key.
  if (key?.type !== "service_account" || !key.client_email || !key.private_key) throw new Error("The key for Google Play is not the JSON key of a service account");
  return { email: key.client_email, privateKey: key.private_key };
}

/** A signed request for one hour of access: https://developers.google.com/identity/protocols/oauth2/service-account */
async function accessToken(key, request) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claim = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: key.email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: TOKEN, iat: now, exp: now + 3600 })}`;
  let signature;
  try {
    signature = sign("RSA-SHA256", Buffer.from(claim), key.privateKey).toString("base64url");
  } catch {
    throw new Error("The private key in the key for Google Play cannot be read");
  }
  const { access_token: token } = await answer("sign in", request(TOKEN, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${claim}.${signature}` }),
    signal: AbortSignal.timeout(60_000),
  }));
  if (!token) throw new Error("Google Play, sign in: no access in the answer");
  return token;
}

async function answer(step, response) {
  let res;
  let text;
  try {
    res = await response;
    text = await res.text();
  } catch {
    throw new Error(`Google Play, ${step}: no answer`);
  }
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new Error(`Google Play, ${step}: ${data.error?.message ?? data.error_description ?? "refused"} (${res.status})`);
  return data;
}

/**
 * One edit: nothing in it counts before the commit, and an edit that fails is deleted.
 * A dry run signs in, reads the numbers and the tracks, deletes its empty edit and never sends the file.
 */
export async function sendToPlay({ key, id, number, bundle, dryRun = false, draft = false, request = fetch }) {
  const token = await accessToken(key, request);
  const call = (step, method, path, body, { upload = false, type = "application/json" } = {}) =>
    answer(step, request(`https://androidpublisher.googleapis.com/${upload ? "upload/" : ""}androidpublisher/v3/applications/${id}/edits${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": type } : {}) },
      body,
      signal: AbortSignal.timeout(upload ? 900_000 : 120_000),
    }));
  const { id: edit } = await call("open an edit", "POST", "", "{}");
  if (!edit) throw new Error("Google Play, open an edit: no edit in the answer");
  let committed = false;
  try {
    const { bundles = [] } = await call("read the builds", "GET", `/${edit}/bundles`);
    const { tracks = [] } = await call("read the tracks", "GET", `/${edit}/tracks`);
    const codes = [...bundles.map((b) => b.versionCode), ...tracks.flatMap((t) => (t.releases ?? []).flatMap((r) => r.versionCodes ?? []))].map(Number);
    checkNumber(number, Math.max(0, ...codes), "Google Play");
    // The guide of Google calls the internal track "qa", its API and tools also "internal": take the one this app has.
    const track = tracks.map((t) => t.track).find((name) => name === "internal" || name === "qa");
    if (!track) throw new Error("Google Play: the app has no internal testing track. Set it up in Play Console first.");
    if (dryRun) return { track };
    const sent = await call("send the file", "POST", `/${edit}/bundles?uploadType=media`, bundle, { upload: true, type: "application/octet-stream" });
    if (sent.versionCode !== number || sent.sha256?.toLowerCase() !== createHash("sha256").update(bundle).digest("hex")) throw new Error("Google Play got another file than the one sent. Nothing was released.");
    await call("set the track", "PUT", `/${edit}/tracks/${track}`, JSON.stringify({ track, releases: [{ versionCodes: [String(number)], status: draft ? "draft" : "completed" }] }));
    try {
      // By default a commit cancels what Google is reviewing right now.
      await call("release", "POST", `/${edit}:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW`);
    } catch (e) {
      if (/no answer$/.test(e.message)) throw new Error(`${e.message}. The build may be there: look in Play Console before you try again.`);
      if (/draft app/i.test(e.message)) throw new Error(`${e.message}\nThe app is still a draft. Use --draft and finish the release in Play Console.`);
      throw e;
    }
    committed = true;
    return { track };
  } finally {
    if (!committed) await call("delete the edit", "DELETE", `/${edit}`).catch(() => {});
  }
}

function sendToApple(archive, run) {
  const work = mkdtempSync(join(tmpdir(), "desk-upload-"));
  try {
    run("xcodebuild", ["-exportArchive", "-archivePath", archive, "-exportPath", work, "-exportOptionsPlist", join(root, "apps/mobile/native/upload-store-ios.plist"), "-allowProvisioningUpdates"], { show: true });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function upload(args, { env = process.env, run = runCommand, request = fetch, log = console.log } = {}) {
  const { store, file, dryRun, beforeBuild, draft } = readOptions(args);
  const { expo } = JSON.parse(readFileSync(join(root, "apps/mobile/app.json"), "utf8"));
  const wanted = { id: store === "play" ? expo.android.package : expo.ios.bundleIdentifier, version: expo.version, number: Number(env.DESK_BUILD_NUMBER) };
  const commit = cleanCommit(run);
  checkNumber(wanted.number, lastSent(store, env), "the record on this Mac");
  if (beforeBuild) {
    // Before a build of many minutes: without a key it would be for nothing.
    if (store === "play") playKey(env, run);
    return;
  }
  if (!existsSync(file)) throw new Error(`${file} is not there. Build it first: release-mobile.sh ${store}`);
  const source = existsSync(`${file}.source`) ? readFileSync(`${file}.source`, "utf8").trim() : "";
  if (source !== commit) throw new Error(`The file was not built from this commit with a clean worktree. Build it again: release-mobile.sh ${store}`);
  (store === "play" ? checkBundle : checkArchive)(file, wanted, run, env);
  const name = `${wanted.version} (${wanted.number})`;
  log(`The file is right: ${wanted.id} ${name}, signed`);
  if (store === "play") {
    const { track } = await sendToPlay({ key: playKey(env, run), id: wanted.id, number: wanted.number, bundle: dryRun ? undefined : readFileSync(file), dryRun, draft, request });
    if (dryRun) return log(`Dry run: Google Play would take ${name} for the track ${track}. Nothing was sent.`);
  } else {
    if (dryRun) return log(`Dry run: ${name} is ready for App Store Connect. Apple was not asked and nothing was sent.`);
    sendToApple(file, run);
  }
  log(store === "play" ? `Google Play has ${name}${draft ? " as a draft: finish the release in Play Console" : " in the internal test"}` : `App Store Connect has ${name}. Next: encryption, the group and "What to Test".`);
  try {
    recordSent(store, wanted.number, env);
  } catch {
    log(`Sent, but the record on this Mac could not be written. The next build must be greater than ${wanted.number}.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await upload(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
