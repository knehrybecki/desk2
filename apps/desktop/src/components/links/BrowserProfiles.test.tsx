// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/api", () => ({ isTauriRuntime: () => true }));

import type { BrowserProfiles } from "@/lib/browserProfile";
import type { NativeTab } from "@/lib/nativeBrowser";
import { setPrefs } from "@/state/prefs";
import { ProfileButton, ProfilePanel } from "./BrowserProfiles";
import { BrowserStart } from "./BrowserStart";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const JAN = { sourceId: "chrome:1:Default", name: "Jan", email: "jan@example.com", browserName: "Chrome" };
const TESTS = { sourceId: "brave:2:Default", name: "Testy", email: null, browserName: "Brave" };
const tab = { id: "t1", sessionId: "desk", url: "https://shop.example/", title: "", loading: false, zoom: 1 } satisfies NativeTab;
let answer: BrowserProfiles;
let host: HTMLElement;
let root: Root;
let session = 0;
const closed = vi.fn();
const draw = (what: "start" | "panel") => act(async () => root.render(
  <>
    <ProfileButton session={`s${session}`} tab={tab} open={false} onToggle={() => {}} className="key" />
    {what === "start" ? <BrowserStart session={`s${session}`} onOpen={() => {}} /> : <ProfilePanel session={`s${session}`} tab={tab} onClose={closed} />}
  </>,
));
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
const click = (name: string) => act(async () => button(name).click());

beforeEach(() => {
  setPrefs({ lang: "pl" });
  session += 1;
  answer = { supported: true, profiles: [JAN, TESTS], used: null };
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: { sourceId?: string }) => {
    if (command === "browser_profile_use") answer = { ...answer, used: { sourceId: args.sourceId!, name: "Jan", at: Date.now() } };
    return answer;
  });
  closed.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("offers the profiles on the empty page and shows the used one on the bar", async () => {
  await draw("start");
  expect([...host.querySelectorAll(".profile-row small")].map((x) => x.textContent)).toEqual(["jan@example.com · Chrome", "bez konta Google · Brave"]);
  expect(host.querySelector(".br-start-tile")).toBeNull();
  await click("Użyj: Jan");
  expect(invoke).toHaveBeenLastCalledWith("browser_profile_use", { sessionId: `s${session}`, sourceId: JAN.sourceId });
  expect(host.querySelector(".profile-row[data-used] small")!.textContent).toMatch(/^Używany · logowania z dziś, \d\d:\d\d$/);
  expect(host.querySelector(".key .profile-face")!.textContent).toBe("J");
});

it("closes the panel when the profile is taken, not when the person says no", async () => {
  await draw("panel");
  const take = invoke.getMockImplementation()!;
  invoke.mockImplementation(async () => answer);
  await click("Użyj: Jan");
  expect(closed).not.toHaveBeenCalled();
  invoke.mockImplementation(take);
  await click("Użyj: Jan");
  expect(closed).toHaveBeenCalledOnce();
});

it("lets one thing run at a time and says what went wrong", async () => {
  await draw("panel");
  let fail = (_: string) => {};
  invoke.mockImplementation(() => new Promise((_, no) => (fail = no)));
  await click("Użyj: Testy");
  expect([button("Użyj: Jan").disabled, button("Wyloguj Deska ze wszystkich stron").disabled]).toEqual([true, true]);
  await act(async () => fail("Chrome zapisuje dane"));
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Chrome zapisuje dane");
  expect(button("Użyj: Jan").disabled).toBe(false);
  expect(closed).not.toHaveBeenCalled();
});

it("keeps the key and the tiles where profiles do not work", async () => {
  answer = { supported: false, profiles: [], used: null };
  await draw("start");
  expect(button("Zaloguj się w Chrome lub Brave")).toBeTruthy();
  expect(host.querySelectorAll(".br-start-tile").length).toBeGreaterThan(0);
});
