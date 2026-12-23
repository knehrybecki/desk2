// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dialogOpen } from "./floaters";

const shown = { length: 1 } as DOMRectList;
const none = { length: 0 } as DOMRectList;

beforeEach(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) { return this.closest("[hidden]") ? none : shown; });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("a dialog that blocks the browser beside a session", () => {
  it("is not a card in the corner, so the page and ⌘W go on working beside an approval", () => {
    document.body.innerHTML = `<div data-top-right-stack=""><section role="alertdialog">Zgoda</section></div>`;
    expect(dialogOpen()).toBe(false);
  });

  it("is every other dialog that is shown, also with a card in the corner", () => {
    for (const dialog of [`role="dialog"`, `role="alertdialog"`, `aria-modal="true"`]) {
      document.body.innerHTML = `<div data-top-right-stack=""><section role="alertdialog"></section></div><div ${dialog}></div>`;
      expect(dialogOpen(), dialog).toBe(true);
      document.body.innerHTML = `<div ${dialog} hidden></div>`;
      expect(dialogOpen(), `${dialog} hidden`).toBe(false);
    }
  });
});
