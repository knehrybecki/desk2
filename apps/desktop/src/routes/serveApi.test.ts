import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const invoke = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { serveApi, serveErrorKind, targetLabel } from "./serveApi";

it("asks for the fingerprint first and installs only the fingerprint the owner confirmed", async () => {
  await serveApi.probe("dev@box.example.test");
  expect(invoke).toHaveBeenLastCalledWith("serve_probe", { target: "dev@box.example.test" });
  await serveApi.add("dev@box.example.test", "SHA256:abc");
  expect(invoke).toHaveBeenLastCalledWith("serve_add", { target: "dev@box.example.test", fingerprint: "SHA256:abc" });
});
it("updates, removes and attaches through the backend, passing no token", async () => {
  await serveApi.update("dev@box");
  expect(invoke).toHaveBeenLastCalledWith("serve_update", { alias: "dev@box" });
  await serveApi.remove("dev@box", false);
  expect(invoke).toHaveBeenLastCalledWith("serve_remove", { alias: "dev@box", killSessions: false });
  await serveApi.attachCommand("dev@box", "work");
  expect(invoke).toHaveBeenLastCalledWith("serve_attach_command", { alias: "dev@box", session: "work" });
  await serveApi.newSession("dev@box", "work");
  expect(invoke).toHaveBeenLastCalledWith("serve_new_session", { alias: "dev@box", name: "work", cwd: null });
  for (const call of invoke.mock.calls) expect(JSON.stringify(call)).not.toMatch(/token/i);
});
it("recognises a changed host key and labels hosts", () => {
  expect(serveErrorKind("HOST_KEY_CHANGED: UWAGA: klucz")).toBe("hostKey");
  expect(serveErrorKind("UNREACHABLE: x")).toBe("other");
  expect(targetLabel({ user: "dev", host: "box", port: 22 })).toBe("dev@box");
  expect(targetLabel({ user: "dev", host: "box", port: 2200 })).toBe("dev@box:2200");
});
it("is wired into the Zdalnie screen and allowed from the main capability only", () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
  expect(read("./remoteNative.tsx")).toContain("<ServeHosts />");
  expect(read("./remoteServe.tsx")).toContain("Dodaj serwer");
  const caps = JSON.parse(read("../../src-tauri/capabilities/default.json"));
  for (const n of ["hosts", "probe", "add", "update", "remove", "sessions", "new-session", "attach-command", "open-web"]) expect(caps.permissions).toContain("allow-serve-" + n);
  const lib = read("../../src-tauri/src/lib.rs");
  for (const n of ["serve_hosts", "serve_probe", "serve_add", "serve_update", "serve_remove", "serve_sessions", "serve_new_session", "serve_attach_command", "serve_open_web"]) expect(lib).toContain(`            ${n},`);
});
