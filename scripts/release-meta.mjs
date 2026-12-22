#!/usr/bin/env node
// Resolves release version, prerelease flag, and changelog body for release.yml and mobile-release.yml.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function resolveReleaseMeta({ manifestVersion, ref = "", refName = "" }) {
  const cleanManifest = String(manifestVersion || "").trim().replace(/^v/, "");
  const cleanTag = ref.startsWith("refs/tags/")
    ? String(refName || "").trim().replace(/^(mobile-)?v/, "")
    : "";
  const version = cleanTag || cleanManifest;
  if (!version) {
    throw new Error("Could not determine release version from tag or tauri.conf.json.");
  }
  return {
    version,
    prerelease: version.includes("-"),
  };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractChangelogSection(markdown, version) {
  const cleanVersion = String(version || "").trim().replace(/^v/, "");
  if (!cleanVersion) return null;
  const escaped = escapeRegExp(cleanVersion);
  const targetHeading = new RegExp(`^##\\s+(?:\\[v?${escaped}\\]|v?${escaped})(?:\\s.*)?$`);
  const anySectionHeading = /^##\s+/;
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");

  let inFence = false;
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (start === -1) {
      if (targetHeading.test(line)) {
        start = i + 1;
      }
    } else if (anySectionHeading.test(line)) {
      end = i;
      break;
    }
  }
  if (start === -1) return null;
  const body = lines.slice(start, end).join("\n").trim();
  return body || null;
}

function main() {
  const tauriConfPath = path.join(root, "apps/desktop/src-tauri/tauri.conf.json");
  const changelogPath = path.join(root, "CHANGELOG.md");
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  const meta = resolveReleaseMeta({
    manifestVersion: tauriConf.version,
    ref: process.env.GITHUB_REF || "",
    refName: process.env.GITHUB_REF_NAME || "",
  });
  const changelog = fs.readFileSync(changelogPath, "utf8");
  const body = extractChangelogSection(changelog, meta.version);
  if (!body) {
    throw new Error(`No non-empty CHANGELOG.md section found for version ${meta.version}.`);
  }

  if (process.env.GITHUB_OUTPUT) {
    const delimiter = `EOF_${crypto.randomBytes(12).toString("hex")}`;
    const out = [
      `version=${meta.version}`,
      `prerelease=${meta.prerelease}`,
      `body<<${delimiter}`,
      body,
      delimiter,
      "",
    ].join("\n");
    fs.appendFileSync(process.env.GITHUB_OUTPUT, out);
  } else {
    console.log(JSON.stringify({ ...meta, body }, null, 2));
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main();
}
