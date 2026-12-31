#!/usr/bin/env node
// Verifies that every package and Tauri manifest carries the exact same version, and that it has its "What's new".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireWhatsNew } from "./whats-new.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const jsonFiles = [
  "package.json",
  "apps/desktop/package.json",
  "apps/mobile/package.json",
  "packages/protocol/package.json",
  "packages/ui/package.json",
  "apps/desktop/src-tauri/tauri.conf.json",
];

function readCargoVersion(relPath) {
  const text = fs.readFileSync(path.join(root, relPath), "utf8");
  let inPackage = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inPackage = line === "[package]";
      continue;
    }
    if (inPackage) {
      const match = line.match(/^version\s*=\s*"([^"]+)"/);
      if (match) return match[1];
    }
  }
  throw new Error(`Missing [package] version in ${relPath}`);
}

const entries = jsonFiles.map((relPath) => {
  const data = JSON.parse(fs.readFileSync(path.join(root, relPath), "utf8"));
  if (typeof data.version !== "string" || data.version.trim() === "") {
    throw new Error(`Missing string version in ${relPath}`);
  }
  return { file: relPath, version: data.version };
});

entries.push({ file: 'apps/mobile/app.json', version: JSON.parse(fs.readFileSync(path.join(root, 'apps/mobile/app.json'), 'utf8')).expo.version });

entries.push({
  file: "apps/desktop/src-tauri/Cargo.toml",
  version: readCargoVersion("apps/desktop/src-tauri/Cargo.toml"),
});

const mobile = JSON.parse(fs.readFileSync(path.join(root, "apps/mobile/app.json"), "utf8"));
entries.push({ file: "apps/mobile/app.json expo.version", version: mobile.expo?.version });

const unique = new Set(entries.map((e) => e.version));
if (unique.size !== 1) {
  console.error("Version mismatch detected:");
  for (const e of entries) {
    console.error(`  ${e.file}: ${e.version}`);
  }
  process.exit(1);
}

try {
  requireWhatsNew(entries[0].version);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

console.log(`All ${entries.length} manifests match version ${entries[0].version}.`);
