import assert from "node:assert/strict";
import test from "node:test";
import { developerId, withMac } from "./release-mac.mjs";

const id = "A".repeat(40);

test("the same certificate in several keychains is one certificate", () => {
  const line = `  1) ${id} "Developer ID Application: Somebody (TEAM)"\n`;
  assert.equal(developerId(`  1) ${"B".repeat(40)} "Apple Development: x"\n${line}${line}`), id);
  assert.throws(() => developerId(`  1) ${"B".repeat(40)} "Apple Development: x"`), /found 0/);
  assert.throws(() => developerId(line + line.replace(id, "C".repeat(40))), /found 2/);
});

test("the Mac joins latest.json and the other systems stay", () => {
  const latest = { version: "2.0.0", platforms: { "linux-x86_64": { url: "l", signature: "s" } } };
  const merged = withMac(latest, { version: "2.0.0", signature: "mac" });
  assert.deepEqual(merged.platforms["linux-x86_64"], { url: "l", signature: "s" });
  assert.equal(merged.platforms["darwin-aarch64"].signature, "mac");
  assert.match(merged.platforms["darwin-aarch64"].url, /v2\.0\.0\/Desk\.2_aarch64\.app\.tar\.gz$/);
  assert.throws(() => withMac(latest, { version: "2.0.1", signature: "mac" }), /not 2\.0\.1/);
});
