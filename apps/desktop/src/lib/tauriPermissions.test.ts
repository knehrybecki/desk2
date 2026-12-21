import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every Rust command needs an entry in build.rs and an allow-* permission in the
// main window's capability, or Tauri rejects the call at runtime. Merges have
// dropped these entries before while the code still compiled.
const tauriDir = fileURLToPath(new URL("../../src-tauri/", import.meta.url));
const read = (file: string) => readFileSync(tauriDir + file, "utf8");

function handlerCommands(): string[] {
  const lines = read("src/lib.rs").split("\n");
  const start = lines.findIndex((line) => line.includes("generate_handler!["));
  const commands: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const text = line.replace(/\/\/.*/, "").trim();
    if (text.startsWith("])")) break;
    if (text.startsWith("#[")) continue;
    for (const part of text.split(",")) {
      const name = part.trim().split("::").pop();
      if (name) commands.push(name);
    }
  }
  return commands;
}

describe("Tauri command permissions", () => {
  const commands = handlerCommands();

  it("finds the command list", () => {
    expect(commands.length).toBeGreaterThan(100);
  });

  it("lists every command in build.rs", () => {
    const listed = new Set(read("build.rs").match(/"[a-z0-9_]+"/g)?.map((s) => s.slice(1, -1)));
    expect(commands.filter((c) => !listed.has(c))).toEqual([]);
  });

  it("allows every command in the main window", () => {
    const perms = new Set<string>(
      JSON.parse(read("capabilities/default.json")).permissions.filter((p: unknown) => typeof p === "string"),
    );
    expect(commands.filter((c) => !perms.has(`allow-${c.replaceAll("_", "-")}`))).toEqual([]);
  });
});
