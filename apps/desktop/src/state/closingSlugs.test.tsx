// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useClosingSlugs } from "./closingSlugs";

let root: Root;
let now: ReturnType<typeof useClosingSlugs>;
const Probe = () => { now = useClosingSlugs(); return null; };

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
});
afterEach(() => act(async () => root.unmount()));

it("takes a session off the screen before the backend answers, each on its own", async () => {
  let endA = () => {};
  let endB = () => {};
  let a!: Promise<void>;
  let b!: Promise<void>;
  await act(async () => {
    a = now.whileClosing("a", () => new Promise((done) => { endA = done; }));
    b = now.whileClosing("b", () => new Promise((done) => { endB = done; }));
  });
  expect([...now.closing]).toEqual(["a", "b"]);
  await act(async () => { endA(); await a; });
  expect([...now.closing]).toEqual(["b"]);
  await act(async () => { endB(); await b; });
  expect(now.closing.size).toBe(0);
});

it("brings the session back when it could not be closed", async () => {
  let error: unknown;
  await act(async () => { await now.whileClosing("a", () => Promise.reject(new Error("tmux"))).catch((e) => { error = e; }); });
  expect(String(error)).toContain("tmux");
  expect(now.closing.size).toBe(0);
});
