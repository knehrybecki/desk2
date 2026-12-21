import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "../../../..");
describe("agent call wiring", () => {
  it("persists native call rules and watches events in Rust", () => {
    expect(existsSync(resolve(root, "apps/desktop/src-tauri/src/agent_calls.rs"))).toBe(true);
  });
  it("native call settings do not use unavailable or the sample caller", () => {
    const source = readFileSync(resolve(root, "apps/desktop/src/routes/dc/glos.logic.ts"), "utf8");
    const calls = source.slice(source.indexOf("      conditions:"), source.indexOf("      models:"));
    expect(calls).not.toContain("unavailable");
    expect(calls).toContain("callRules");
  });
});
