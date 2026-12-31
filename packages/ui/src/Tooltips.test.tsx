// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tooltips } from "./Tooltips";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("an icon keeps its name for a screen reader while its tooltip is shown, and gets the title back", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  document.body.insertAdjacentHTML("beforeend", `<button id="icon" title="Usuń"><svg></svg></button><button id="word" title="Zapisz plik na dysku">Zapisz</button>`);
  const [icon, word] = [document.getElementById("icon")!, document.getElementById("word")!];
  const rest = (el: Element) => act(() => { el.dispatchEvent(new Event("pointerover", { bubbles: true })); vi.advanceTimersByTime(600); });
  act(() => root.render(<Tooltips />));

  rest(icon);
  expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Usuń");
  expect([icon.getAttribute("aria-label"), icon.hasAttribute("title")]).toEqual(["Usuń", false]);

  rest(word);
  expect([icon.title, icon.hasAttribute("aria-label")]).toEqual(["Usuń", false]);
  expect(document.getElementById(word.getAttribute("aria-describedby")!)?.textContent).toBe("Zapisz plik na dysku");

  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(document.querySelector("[role=tooltip]")).toBeNull();
  act(() => void document.documentElement.dispatchEvent(new Event("pointerleave")));
  expect([word.title, word.hasAttribute("aria-describedby")]).toEqual(["Zapisz plik na dysku", false]);
  act(() => root.unmount());
});

it("leaves the system no title to show beside ours: not before the wait, not around the button, not after a click or a new text", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  document.body.insertAdjacentHTML("beforeend", `<section id="tile" title="Kafelek"><button id="send" title="Wyślij" aria-label="Wyślij"><svg></svg></button></section>`);
  const [tile, send] = [document.getElementById("tile")!, document.getElementById("send")!];
  const titles = () => [tile, send].map((el) => el.getAttribute("title"));
  act(() => root.render(<Tooltips />));
  act(() => void send.dispatchEvent(new Event("pointerover", { bubbles: true })));
  expect(titles()).toEqual([null, null]);

  act(() => void vi.advanceTimersByTime(600));
  await act(async () => send.setAttribute("title", "Zatrzymaj"));
  expect([document.querySelector("[role=tooltip]")?.textContent, ...titles()]).toEqual(["Zatrzymaj", null, null]);

  act(() => {
    window.dispatchEvent(new Event("pointerdown"));
    send.firstElementChild!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(600);
  });
  expect([document.querySelector("[role=tooltip]"), ...titles(), send.getAttribute("aria-label")]).toEqual([null, null, null, "Wyślij"]);

  act(() => void document.body.dispatchEvent(new Event("pointerover", { bubbles: true })));
  expect(titles()).toEqual(["Kafelek", "Zatrzymaj"]);
  act(() => root.unmount());
});

it("the keyboard brings it at once and takes it away, but a text field and a click with the mouse have none", () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  document.body.insertAdjacentHTML("beforeend", `<button id="bell" title="Powiadomienia · ⌘U" aria-label="Powiadomienia"></button><input id="name" title="Nazwa">`);
  const [bell, name] = [document.getElementById("bell")!, document.getElementById("name")!];
  const shown = () => document.querySelector("[role=tooltip]")?.textContent;
  act(() => root.render(<Tooltips />));
  const visible = vi.spyOn(bell, "matches").mockImplementation((s) => s === ":focus-visible" || Element.prototype.matches.call(bell, s));
  act(() => void bell.dispatchEvent(new Event("focusin", { bubbles: true })));
  expect([shown(), bell.hasAttribute("title")]).toEqual(["Powiadomienia · ⌘U", false]);
  act(() => void bell.dispatchEvent(new Event("focusout", { bubbles: true })));
  expect([shown(), bell.title]).toEqual([undefined, "Powiadomienia · ⌘U"]);
  visible.mockImplementation((s) => s !== ":focus-visible" && Element.prototype.matches.call(bell, s));
  act(() => void bell.dispatchEvent(new Event("focusin", { bubbles: true })));
  act(() => { name.focus(); name.dispatchEvent(new Event("focusin", { bubbles: true })); });
  expect(shown()).toBeUndefined();
  act(() => root.unmount());
});
