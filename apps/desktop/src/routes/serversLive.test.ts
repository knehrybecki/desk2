import { afterEach, describe, expect, it, vi } from "vitest";
import { Component } from "./dc/servers.logic";
afterEach(() => vi.unstubAllGlobals());
describe("native server activity", () => {
  const props = () => ({ inventory: { hosts: [], knownHostsCount: 0 }, tr: (x: string) => x, actions: {}, toast: vi.fn(),
    activity: [{ id: "backend-1", kind: "mapped", host: "test-host", tsMs: 12000, count: 3 }], activityError: false });
  it("uses only the events supplied by the backend, including later updates", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, matchMedia: () => ({ matches: false }) });
    const timer = vi.spyOn(globalThis, "setInterval");
    const logic = new Component(props());
    logic.componentDidMount();
    expect(timer).not.toHaveBeenCalled();
    expect(logic.renderVals().feedItems).toHaveLength(1);
    expect(logic.renderVals().feedItems[0]).toMatchObject({ hostTitle: "test-host", text: "Wczytano wynik mapowania: 3 usług" });
    const next = { ...props(), activity: [] };
    logic.props = next;
    logic.componentDidUpdate();
    expect(logic.renderVals().feedItems).toHaveLength(0);
    logic.componentWillUnmount();
    timer.mockRestore();
  });
  it("does not claim that a configured host is connected or run invented approvals", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, matchMedia: () => ({ matches: false }) });
    const p = props();
    const logic = new Component(p);
    expect(logic.renderVals().feedItems.every((e: {pending:boolean}) => !e.pending)).toBe(true);
    logic.resolveFeedDecision({id: "backend-1", hostId: "test-host"}, "approved");
    expect(p.toast).not.toHaveBeenCalledWith(expect.stringContaining("Zatwierdzono zmianę"));
  });
});