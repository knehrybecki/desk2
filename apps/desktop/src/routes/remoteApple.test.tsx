// @vitest-environment happy-dom
// Where an own Apple key is shown, with the shared server and without it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppleAdvanced, AppleMain } from "./remoteApple";
import { remoteNative, type AppleKey } from "./remoteNativeApi";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

const key = (configured: boolean, server: boolean): AppleKey => ({ configured, server, teamId: "T", keyId: configured ? "ABC1234567" : "", bundleId: "b" });
let root: Root;
let host: HTMLDivElement;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const run = async (action: () => Promise<unknown>) => void (await action());
async function show(first: AppleKey) {
  vi.spyOn(remoteNative, "appleKey").mockResolvedValue(first);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <div id="main"><AppleMain phones={1} run={run} /></div>
        <div id="advanced"><AppleAdvanced phones={1} run={run} /></div>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
const buttons = (id: string) => [...host.querySelectorAll<HTMLButtonElement>(`#${id} button`)];
const names = (id: string) => buttons(id).map((b) => b.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("with the server an own key is only under Advanced, added or not", async () => {
  await show(key(false, true));
  expect(names("main")).toEqual([]);
  expect(host.querySelector("#main")!.textContent).toContain("przez serwer Deska");
  expect(names("advanced")).toEqual(["Dodaj klucz Apple", "Utwórz klucz na stronie Apple"]);

  await act(async () => root.render(null));
  await show(key(true, true));
  expect(names("main")).toEqual([]);
  expect(host.querySelector("#main")!.textContent).toContain("prosto przez Apple");
  expect(host.querySelector("#main")!.textContent).not.toContain("ABC1234567");
  expect(names("advanced")).toEqual(["Zmień klucz", "Usuń klucz"]);
});

it("without the server everything stays in the main part", async () => {
  await show(key(false, false));
  expect(names("main")).toEqual(["Dodaj klucz Apple", "Utwórz klucz na stronie Apple"]);
  expect(host.querySelector("#advanced")!.textContent).toBe("");

  await act(async () => root.render(null));
  await show(key(true, false));
  expect(names("main")).toEqual(["Zmień klucz"]);
  expect(host.querySelector("#advanced")!.textContent).toBe("");
});

it("removes the key only after a yes, and then shows the way through the server", async () => {
  await show(key(true, true));
  const remove = vi.spyOn(remoteNative, "removeAppleKey").mockResolvedValue(key(false, true));
  const click = (name: string) => act(async () => buttons("advanced").find((b) => b.textContent === name)!.click());
  await click("Usuń klucz");
  expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain("Usunąć klucz Apple z Deska?");
  await click("Anuluj");
  expect(names("advanced")).toEqual(["Zmień klucz", "Usuń klucz"]);
  expect(remove).not.toHaveBeenCalled();

  await click("Usuń klucz");
  vi.mocked(remoteNative.appleKey).mockResolvedValue(key(false, true));
  await click("Tak, usuń");
  await settle();
  expect(remove).toHaveBeenCalledOnce();
  expect(names("advanced")).toEqual(["Dodaj klucz Apple", "Utwórz klucz na stronie Apple"]);
  expect(host.querySelector("#main")!.textContent).toContain("przez serwer Deska");
});
