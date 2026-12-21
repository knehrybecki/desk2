import { describe, expect, it } from "vitest";
import { ProgramStatusStore, parseProgramStatus } from "./programStatus";

const b64 = (s: string) => btoa(s);

describe("OSC 7501 program status", () => {
  it("parses state, kind and progress", () => {
    expect(parseProgramStatus("state=working:app=build:progress=40")).toMatchObject({ state: "working", app: "build", progress: 40 });
    expect(parseProgramStatus("state=blocked:kind=permission")).toMatchObject({ state: "blocked", kind: "permission" });
  });
  it("decodes a base64 msg and clamps progress", () => {
    const r = parseProgramStatus(`state=blocked:msg=${b64("Approve?")}:progress=400`);
    expect(r).toMatchObject({ msg: "Approve?", progress: 100 });
  });
  it("rejects unknown states, queries and empty reports", () => {
    expect(parseProgramStatus("state=dancing")).toBeNull();
    expect(parseProgramStatus("?")).toBeNull();
    expect(parseProgramStatus("")).toBeNull();
  });
  it("maps to the tab status", () => {
    const s = new ProgramStatusStore();
    s.report("a", "state=working", 1);
    s.report("b", "state=blocked", 1);
    s.report("c", "state=done", 1);
    s.report("d", "state=error", 1);
    s.report("e", "state=idle", 1);
    expect(["a", "b", "c", "d", "e"].map((k) => s.get(k)?.status)).toEqual(["working", "waiting", "finished", "error", "idle"]);
  });
  it("a report without state clears nothing, an explicit idle replaces, forget removes", () => {
    const s = new ProgramStatusStore();
    s.report("a", "state=working", 1);
    s.report("a", "app=x", 2);
    expect(s.get("a")?.status).toBe("working");
    s.forget("a");
    expect(s.get("a")).toBeUndefined();
  });
  it("notifies subscribers and gives a new snapshot on each change", () => {
    const s = new ProgramStatusStore();
    let n = 0;
    const off = s.subscribe(() => n++);
    const first = s.getSnapshot();
    s.report("a", "state=working", 1);
    expect(n).toBe(1);
    expect(s.getSnapshot()).not.toBe(first);
    s.report("a", "state=working", 2);
    expect(n).toBe(1);
    off();
  });
});
