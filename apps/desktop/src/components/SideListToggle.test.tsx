// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setPrefs } from "@/state/prefs";
import { SideListToggle, useSideList } from "./SideListToggle";

let root: Root;
let host: HTMLDivElement;
let narrow = false;

function Screen() {
  const list = useSideList();
  // What rozmowa.css does with the two attributes.
  const seen = list.show && (!narrow || list.drawer);
  return <>
    <aside data-side-list="" style={{ display: seen ? "flex" : "none" }}><SideListToggle list={list} /><button id="bot" onClick={list.picked} /></aside>
    <SideListToggle list={list} opens />
  </>;
}
const draw = () => act(async () => root.render(<Screen key={String(narrow)} />));
const shown = () => host.querySelector<HTMLElement>("aside")!.style.display !== "none";
const click = (q: string) => act(async () => host.querySelector<HTMLElement>(q)!.click());
const press = () => act(async () => void window.dispatchEvent(new CustomEvent("desk-shortcut", { detail: "sidebar", cancelable: true })));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.unstubAllGlobals();
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it("in a wide window the button and the shortcut hide the list and bring it back", async () => {
  narrow = false;
  await draw();
  expect(shown()).toBe(true);
  await click('[aria-label="Ukryj listę"]');
  expect(shown()).toBe(false);
  await click('[aria-label="Pokaż listę"]');
  expect(shown()).toBe(true);
  await press();
  expect(shown()).toBe(false);
  await press();
  expect(shown()).toBe(true);
});

it("in a narrow window the list starts hidden, opens over the conversation and goes away after a choice", async () => {
  narrow = true;
  await draw();
  expect(shown()).toBe(false);
  await press();
  expect(shown()).toBe(true);
  await click("#bot");
  expect(shown()).toBe(false);
  // The owner did not hide it, so a wider window shows it again.
  expect(host.querySelector(".list-open")!.getAttribute("data-hidden")).toBe("false");
  await click('[aria-label="Pokaż listę"]');
  await click('[aria-label="Ukryj listę"]');
  expect(host.querySelector(".list-open")!.getAttribute("data-hidden")).toBe("true");
});
