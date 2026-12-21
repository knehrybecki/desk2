// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { Component } from "./glos.logic";

beforeEach(() => localStorage.clear());

it("mirrors a global stop instead of re-enabling the old Głos mode", () => {
  const live = { setMode: vi.fn(), mountPreview: vi.fn(), startTuning: vi.fn(() => true) };
  const props = { live, gestureMode: { mode: 2, seq: 1 }, camera: "running" };
  const screen = new Component(props);
  screen.componentDidMount(); expect(live.setMode).toHaveBeenLastCalledWith(2);
  live.setMode.mockClear();
  screen.props = { ...props, gestureMode: { mode: 0, seq: 2 } };
  screen.componentDidUpdate(props);
  expect(screen.state.mode).toBe(0); expect(live.setMode).not.toHaveBeenCalled();
  screen.componentDidUpdate(screen.props);
  expect(live.setMode).toHaveBeenLastCalledWith(0);
  screen.componentWillUnmount(); expect(live.mountPreview).toHaveBeenLastCalledWith(null);
});

it("takes the app mode on entry without creating or owning another camera", () => {
  localStorage.setItem("desk2.glos.mode", "2");
  const live = { setMode: vi.fn(), mountPreview: vi.fn(), startTuning: vi.fn(() => true) };
  const screen = new Component({ live, gestureMode: { mode: 0, seq: 0 }, camera: "off" });
  screen.componentDidMount();
  expect(screen.state.mode).toBe(0); expect(live.setMode).toHaveBeenCalledWith(0);
  screen.componentWillUnmount(); expect(live.mountPreview).toHaveBeenCalledWith(null);
});
