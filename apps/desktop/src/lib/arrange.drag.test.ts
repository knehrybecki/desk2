// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchArrange } from "./arrange";

let stop: () => void;
let now = 0;
const onDrop = vi.fn();
const onClick = vi.fn();
const row = (id: string) => document.querySelector<HTMLElement>(`[data-drag-id="${id}"]`)!;

beforeEach(() => {
  vi.clearAllMocks();
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  document.body.innerHTML = ["a", "b"].map((id) => `<button data-drag="project" data-drag-id="${id}" data-drop="project" data-drop-id="${id}">${id}</button>`).join("");
  document.body.onclick = onClick;
  stop = watchArrange(onDrop);
});
afterEach(() => { stop(); vi.restoreAllMocks(); });

/** Presses on `a`, moves by `dx` until it is over `over`, and lets go after `ms`; the browser then sends a click. */
const press = (dx: number, over: string, ms: number) => {
  document.elementFromPoint = () => row(over);
  const send = (type: string, x: number) => row("a").dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", clientX: x, clientY: 5 }));
  send("pointerdown", 0);
  send("pointermove", dx);
  now = ms;
  send("pointerup", dx);
  if (over === "a") row("a").click();
};

it("a click during which the hand slipped still counts", () => {
  press(10, "a", 120);
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(onDrop).not.toHaveBeenCalled();
});

it("a longer drag that came back to its place clicks nothing", () => {
  press(10, "a", 900);
  expect(onClick).not.toHaveBeenCalled();
  expect(onDrop).not.toHaveBeenCalled();
});

it("a drop on another row still moves it", () => {
  press(40, "b", 120);
  expect(onDrop).toHaveBeenCalledWith(expect.objectContaining({ kind: "project", id: "a", target: "b" }));
});
