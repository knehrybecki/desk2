// The macOS part of a release, built on the owner's Mac instead of a GitHub runner.
//
//   node scripts/release-mac.mjs build     signed app and DMG
//   node scripts/release-mac.mjs notarize  Apple's check, then the signed update archive
//   node scripts/release-mac.mjs upload    adds the files to the draft release v<version>
//
// Needs, once: a "Developer ID Application" certificate in the keychain, the updater key in
// ~/.tauri/desk2.key (or DESK_UPDATER_KEY) and `xcrun notarytool store-credentials desk`.
// Secrets stay in the keychain and in that file: this script only names them.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireSttHelper, requireZonos3Helper } from "./release-tauri.mjs";
import { requireWhatsNew } from "./whats-new.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const target = "aarch64-apple-darwin";
const bundle = path.join(desktop, "src-tauri/target", target, "release/bundle");
const repo = "knehrybecki/desk2";
const key = process.env.DESK_UPDATER_KEY ?? path.join(os.homedir(), ".tauri/desk2.key");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const app = path.join(bundle, "macos/Desk 2.app");
const out = path.join(bundle, "release");
// The names that tauri-action gives the same files.
const dmg = path.join(out, `Desk.2_${version}_aarch64.dmg`);
const archive = path.join(out, "Desk.2_aarch64.app.tar.gz");

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", ...options });
const read = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" });

/** The certificate by its fingerprint: the same one can lie in several keychains. */
export function developerId(identities) {
  const found = new Set([...identities.matchAll(/([0-9A-F]{40}) "Developer ID Application: /g)].map((m) => m[1]));
  if (found.size !== 1) throw new Error(`Expected one "Developer ID Application" certificate, found ${found.size}.`);
  return [...found][0];
}

/** latest.json of the draft with the Mac in it; the other systems stay as they are. */
export function withMac(latest, { version, signature }) {
  if (latest.version !== version) throw new Error(`latest.json is for ${latest.version}, not ${version}.`);
  const mac = { signature, url: `https://github.com/${repo}/releases/download/v${version}/Desk.2_aarch64.app.tar.gz` };
  return { ...latest, platforms: { ...latest.platforms, "darwin-aarch64": mac, "darwin-aarch64-app": mac } };
}

const steps = {
  build() {
    requireWhatsNew(version);
    const binaries = path.join(desktop, "src-tauri");
    requireSttHelper(binaries, "darwin", "arm64", target);
    requireZonos3Helper(binaries, "darwin", "arm64", target);
    run(process.execPath, ["apps/desktop/scripts/serve-helper.mjs"]);
    const identity = developerId(read("security", ["find-identity", "-v", "-p", "codesigning"]));
    const config = { bundle: { createUpdaterArtifacts: false, macOS: { signingIdentity: identity } } };
    // Run via `pnpm exec tauri build` so Desk's Smooth Work queue admits the outer build once instead of deadlocking its nested `pnpm build` / `cargo build` behind `tauri.js build`.
    run("pnpm", ["exec", "tauri", "build", "--target", target, "--bundles", "app,dmg", "--config", "src-tauri/tauri.macos.stt.conf.json", "--config", JSON.stringify(config)], {
      cwd: desktop,
      // CI: a DMG without opening a Finder window. DESK_RUSTC_BYPASS: release never waits behind queued agent compilers.
      env: { ...process.env, CI: "true", DESK_UPDATER_SIGNING_MISSING: "0", DESK_RUSTC_BYPASS: "1", CARGO_INCREMENTAL: "0" },
    });
    run("codesign", ["--verify", "--deep", "--strict", app]);
    for (const name of ["desk-stt-helper", "zonos3-tts-helper", "reverb-tts-helper"]) {
      if (!fs.existsSync(path.join(app, "Contents/MacOS", name))) throw new Error(`The app has no ${name}.`);
    }
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    fs.copyFileSync(path.join(bundle, "dmg", `Desk 2_${version}_aarch64.dmg`), dmg);
    console.log(`Built ${dmg}`);
  },

  notarize() {
    run("xcrun", ["notarytool", "submit", dmg, "--keychain-profile", "desk", "--wait"]);
    // The ticket covers the app inside too, so the copy for updates gets it as well.
    run("xcrun", ["stapler", "staple", dmg]);
    run("xcrun", ["stapler", "staple", app]);
    run("spctl", ["--assess", "--type", "execute", "--verbose", app]);
    run("tar", ["-czf", archive, "-C", path.dirname(app), path.basename(app)], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    run(process.execPath, ["scripts/tauri.mjs", "signer", "sign", "--private-key-path", key, archive], {
      cwd: desktop,
      env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "" },
    });
  },

  upload() {
    const tag = `v${version}`;
    const { isDraft } = JSON.parse(read("gh", ["release", "view", tag, "-R", repo, "--json", "isDraft"]));
    if (!isDraft) throw new Error(`${tag} is already published.`);
    run("xcrun", ["stapler", "validate", dmg]);
    run("gh", ["release", "download", tag, "-R", repo, "-p", "latest.json", "-D", out, "--clobber"]);
    const file = path.join(out, "latest.json");
    const latest = withMac(JSON.parse(fs.readFileSync(file, "utf8")), {
      version,
      signature: fs.readFileSync(`${archive}.sig`, "utf8"),
    });
    fs.writeFileSync(file, JSON.stringify(latest, null, 2));
    run("gh", ["release", "upload", tag, dmg, archive, `${archive}.sig`, "-R", repo, "--clobber"]);
    // Last, so that it never names a file that is not there yet.
    run("gh", ["release", "upload", tag, file, "-R", repo, "--clobber"]);
  },
};

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const step = steps[process.argv[2]];
  if (!step) throw new Error(`Use: ${Object.keys(steps).join(", ")}.`);
  step();
}
