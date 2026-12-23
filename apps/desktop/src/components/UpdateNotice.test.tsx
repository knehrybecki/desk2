// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UpdateCheckResult } from "@desk2/protocol";
import { UpdateNotice, useUpdateNotice } from "./UpdateNotice";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const found = (version: string): UpdateCheckResult => ({ status: "available", version, notes: "", url: "https://example.com", installable: true }) as UpdateCheckResult;
const HOUR = 60 * 60_000;
let host: HTMLDivElement;
let root: Root;

function Probe({ check, onOpen }: { check: () => Promise<UpdateCheckResult>; onOpen: () => void }) {
  const { update, notice, dismiss } = useUpdateNotice(check, true);
  return <><i data-menu={update?.version ?? ""} /><UpdateNotice update={notice} locked={false} onOpen={onOpen} onLater={dismiss} /></>;
}
const show = async (check: () => Promise<UpdateCheckResult>, onOpen = vi.fn()) => { await act(async () => root.render(<Probe check={check} onOpen={onOpen} />)); return onOpen; };
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = (n: number) => act(async () => host.querySelectorAll("button")[n].click());
const inMenu = () => host.querySelector("i")!.dataset.menu;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("finds a new version by itself, opens it, and after “later” stays only in the menu until the next version", async () => {
  const check = vi.fn(async () => found("2.0.8"));
  const onOpen = await show(check);
  expect(check).not.toHaveBeenCalled();
  await pass(16_000);
  expect(host.textContent).toContain("2.0.8");
  await press(0);
  expect(onOpen).toHaveBeenCalledTimes(1);
  await press(1);
  expect(host.querySelector("article")).toBeNull();
  expect(inMenu()).toBe("2.0.8");
  await pass(7 * HOUR);
  expect(check).toHaveBeenCalledTimes(2);
  expect(host.querySelector("article")).toBeNull();
  check.mockResolvedValue(found("2.0.9"));
  await pass(7 * HOUR);
  expect(host.querySelector("article")?.textContent).toContain("2.0.9");
});

it("says nothing without a network or a new version, and asks again sooner after a failure", async () => {
  const check = vi.fn<() => Promise<UpdateCheckResult>>(async () => ({ status: "unavailable", reason: "offline", releasesUrl: "" }));
  await show(check);
  await pass(16_000);
  expect(host.querySelector("article")).toBeNull();
  check.mockResolvedValue({ status: "upToDate" });
  await pass(HOUR);
  expect(check).toHaveBeenCalledTimes(2);
  expect(host.querySelector("article")).toBeNull();
  expect(inMenu()).toBe("");
});
