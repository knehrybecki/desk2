#!/usr/bin/env node
// Wrapper around @tauri-apps/cli so plain `tauri dev` via package scripts
// always loads src-tauri/tauri.dev.conf.json and stays isolated from stable Desk.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEV_CONFIG = "src-tauri/tauri.dev.conf.json";

export function withDevConfig(args) {
  const sep = args.indexOf("--");
  const cliArgs = sep === -1 ? args : args.slice(0, sep);
  const hasConfig = cliArgs.some(
    (arg) =>
      arg === "--config" ||
      arg === "-c" ||
      arg.startsWith("--config=") ||
      arg.startsWith("-c="),
  );
  const devIndex = cliArgs.indexOf("dev");
  if (devIndex === -1 || hasConfig) return [...args];
  const before = cliArgs.slice(0, devIndex);
  if (before.some((arg) => !arg.startsWith("-"))) return [...args];
  return [
    ...args.slice(0, devIndex + 1),
    "--config",
    DEV_CONFIG,
    ...args.slice(devIndex + 1),
  ];
}

function main() {
  const require = createRequire(import.meta.url);
  const tauriBin = require.resolve("@tauri-apps/cli/tauri.js");
  const forwarded = withDevConfig(process.argv.slice(2));
  const result = spawnSync(process.execPath, [tauriBin, ...forwarded], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? (result.signal ? 1 : 0));
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main();
}
