// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true }));

import { canLogin, loginRefused } from "@/lib/browserLogin";
import type { NativeTab } from "@/lib/nativeBrowser";
import { LoginBar, LoginButton } from "./LoginBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tab = (url: string): NativeTab => ({ id: "t1", sessionId: "desk", url, title: "", loading: false, zoom: 1 });
const REFUSED = "https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com";
let host: HTMLElement;
let root: Root;
const draw = (t: NativeTab) => act(async () => root.render(<><LoginButton tab={t} className="key" /><LoginBar tabs={[t]} active={t} /></>));
const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());

beforeEach(() => {
  invoke.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("waits for the person, then moves the sign-in and goes away", async () => {
  let finish = (_: boolean) => {};
  invoke.mockImplementation((command: string) => (command === "browser_login" ? new Promise<boolean>((done) => (finish = done)) : Promise.resolve()));
  await draw(tab("https://shop.example/login"));
  expect(host.querySelector(".login-bar")).toBeNull();
  await click(".key");
  expect(invoke).toHaveBeenLastCalledWith("browser_login", { tabId: "t1" });
  expect(host.querySelector<HTMLButtonElement>(".key")!.disabled).toBe(true);
  await click(".login-bar .btn-primary");
  expect(invoke).toHaveBeenLastCalledWith("browser_login_end", { ok: true });
  expect(host.querySelectorAll(".login-bar button")).toHaveLength(0);
  await act(async () => finish(true));
  expect(host.querySelector(".login-bar")).toBeNull();
});

it("says what went wrong and lets the person close it", async () => {
  invoke.mockRejectedValue("no browser");
  await draw(tab("https://shop.example/login"));
  await click(".key");
  expect(host.querySelector(".login-bar[role=alert]")!.textContent).toContain("no browser");
  await click(".login-bar .icon-btn");
  expect(host.querySelector(".login-bar")).toBeNull();
});

it("offers the window by itself when Google refuses this browser", async () => {
  await draw(tab(REFUSED));
  expect(host.querySelector(".login-bar")!.textContent).toContain("Google");
  expect(loginRefused("https://shop.example/rejected")).toBe(false);
  expect([canLogin("about:blank"), canLogin(undefined), canLogin("http://localhost:3000")]).toEqual([false, false, true]);
});
