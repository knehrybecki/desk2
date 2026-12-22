import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import viteConfig from "../../vite.config";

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

describe("the bar over the system and what it draws there", () => {
  // The pages ignore errors of their calls, so a missing permission would only show as a bar
  // that does nothing. A spare one would let a page that shows a model's words do more
  // than show them.
  it.each([
    { route: "bar", capability: "freefall" },
    { route: "marks", capability: "freefall-marks" },
  ])("the page $route may call exactly the commands that it calls", ({ route, capability }) => {
    const page = readFileSync(new URL(`../routes/${route}.tsx`, import.meta.url), "utf8");
    const needed = new Set([...page.matchAll(/\binvoke(?:<\w+>)?\("(\w+)"/g)].map((m) => `allow-${m[1].replaceAll("_", "-")}`));
    expect(needed.size).toBeGreaterThan(0);
    const cap = JSON.parse(read(`capabilities/${capability}.json`));
    expect(cap.webviews).toEqual([capability]);
    expect(cap.permissions.toSorted()).toEqual(["core:event:allow-listen", "core:event:allow-unlisten", ...needed].toSorted());
    // Permissions of all files that name a window add up.
    const naming = readdirSync(`${tauriDir}capabilities`).filter((file) => {
      const { webviews = [], windows = [] } = JSON.parse(read(`capabilities/${file}`));
      return [...webviews, ...windows].some((label: string) => new RegExp(`^${label.replaceAll("*", ".*")}$`).test(capability));
    });
    expect(naming).toEqual([`${capability}.json`]);
  });

  it("opens pages that are part of the build", () => {
    const opened = ["bar", "overlay"].flatMap((file) => [...read(`src/freefall/${file}.rs`).matchAll(/"(\w+\.html)"/g)].map((m) => m[1]));
    const built = Object.values((viteConfig as UserConfig).build?.rollupOptions?.input ?? {}).map((file) => basename(file));
    expect(built.toSorted()).toEqual([...opened, "index.html"].toSorted());
  });
});
