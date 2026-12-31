// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoticeView } from "@desk2/protocol";
import { noticeFixture } from "@/lib/noticeFixture";
import { partsOf } from "@/lib/notices";
import type { Notices } from "@/state/notices";

const fake = vi.hoisted(() => ({ now: null as unknown }));
vi.mock("@/state/notices", () => ({ useNotices: () => fake.now }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }) }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../ui/toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui/toast")>();
  return { ...actual, useToast: () => toast };
});
const run = vi.hoisted(() => vi.fn(async (_id: string) => {}));
vi.mock("@/lib/api", () => ({ api: { automationsRunNow: run, automationsList: async () => [] } }));

import { toastTone } from "../ui/toast";
import { NoticeBox } from "./NoticeBox";
import { NoticeCards } from "./NoticeStack";

let host: HTMLDivElement;
let root: Root;
let notices: { [K in keyof Notices]: Notices[K] };
const settings = vi.fn();
const set = (view: NoticeView, over: Partial<Notices> = {}) => {
  notices = { view, parts: partsOf(view), folded: new Set(), boxOpen: false, setBoxOpen: vi.fn(), act: vi.fn(), open: vi.fn(), answer: vi.fn(async () => "sent" as const), asked: () => null, mute: vi.fn(), ...over };
  fake.now = notices;
};
const show = (node: React.ReactNode) => act(async () => root.render(node));
const cards = (over: { locked?: boolean; quiet?: boolean } = {}) => show(<NoticeCards locked={false} quiet={false} onSettings={settings} {...over} />);
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text)!;
const click = (text: string) => act(async () => button(text).click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  window.innerWidth = 1280;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the cards", () => {
  it("answers exactly the request of its card, once it has stood a moment", async () => {
    set(noticeFixture("#/?notices=all"));
    await cards();
    expect(button("Zezwól").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(800));
    await click("Zezwól");
    expect(notices.answer).toHaveBeenCalledWith(expect.objectContaining({ id: "n1", request: "n1" }), { allow: true });
    await click("Tak, pokaż");
    expect(notices.answer).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n2" }), { text: "Tak, pokaż" });
  });
  it("shows two whole cards, a row for the rest and one card of what has finished", async () => {
    set(noticeFixture("#/?notices=all"));
    await cards();
    expect([...host.querySelectorAll("[data-id]")].map((c) => c.getAttribute("data-id"))).toEqual(["n1", "n2"]);
    expect(host.querySelector(".nz-row .nz-faces")).not.toBeNull();
    expect(host.textContent).toContain("Jeszcze 2 czekają");
    expect(host.textContent).toContain("Skończone: 5");
    expect(host.textContent).toContain("Jeszcze 2 w skrzynce");
  });
  it("lights failed cards in rose, waits in amber and finished in emerald, and holds short countdown on hover or focus", async () => {
    const holdShort = vi.fn();
    set(noticeFixture("#/?notices=short"), { holdShort });
    await cards();
    const card = host.querySelector<HTMLElement>('[data-id="n10"]')!;
    expect(card.dataset.tone).toBe("ok");
    await act(async () => { card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(holdShort).toHaveBeenLastCalledWith("n10", true);
    await act(async () => { card.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
    expect(holdShort).toHaveBeenLastCalledWith("n10", false);
    const openBtn = button("Otwórz");
    await act(async () => { openBtn.focus(); });
    expect(holdShort).toHaveBeenLastCalledWith("n10", true);
    await act(async () => { openBtn.blur(); });
    expect(holdShort).toHaveBeenLastCalledWith("n10", false);

    const all = noticeFixture("#/?notices=all");
    const failedOnly = { ...all, rows: [all.rows.find((r) => r.kind === "failed")!] };
    set(failedOnly);
    await cards();
    expect(host.querySelector<HTMLElement>('[data-id="n3"]')!.dataset.tone).toBe("bad");
  });
  it("shows nothing while Desk is locked, on the screens with the list, and under the open list", async () => {
    set(noticeFixture("#/?notices=all"));
    await cards({ locked: true });
    expect(host.innerHTML).toBe("");
    await cards({ quiet: true });
    expect(host.innerHTML).toBe("");
    set({ ...noticeFixture("#/?notices=all"), locked: true });
    await cards();
    expect(host.innerHTML).toBe("");
    set(noticeFixture("#/?notices=all"), { boxOpen: true });
    await cards();
    expect(host.innerHTML).toBe("");
  });
  it("does not take the focus from the message field", async () => {
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    set(noticeFixture("#/?notices=all"));
    await cards();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(document.activeElement).toBe(field);
    field.remove();
  });
  it("puts away what waits and closes what has finished", async () => {
    set(noticeFixture("#/?notices=two"));
    await cards();
    await click("Odłóż do skrzynki: Kolejka webhooków");
    expect(notices.act).toHaveBeenCalledWith({ act: "close", ids: ["n1"] });
    await click("Zamknij: Filtry zamówień");
    expect(notices.act).toHaveBeenLastCalledWith({ act: "close", ids: ["n5"] });
  });
  it("mutes from the menu of a card and leads to the settings", async () => {
    set(noticeFixture("#/?notices=two"));
    await cards();
    await click("Więcej: Kolejka webhooków");
    expect(document.activeElement?.textContent).toBe("Wycisz: Kolejka webhooków");
    await click("Wycisz: Kolejka webhooków");
    expect(notices.mute).toHaveBeenCalledWith("crm-queue", true);
    await click("Więcej: Kolejka webhooków");
    await click("Ustawienia powiadomień");
    expect(settings).toHaveBeenCalled();
  });
  it("re-arms the 700 ms click guard when the stack briefly shrinks and returns to the same order", async () => {
    set(noticeFixture("#/?notices=all"));
    await cards();
    await act(async () => vi.advanceTimersByTime(800));
    expect(button("Zezwól").disabled).toBe(false);

    // 1280 -> 800 (1 whole waiting card) -> 1280 (back to 2 waiting cards) within 84 ms
    await act(async () => {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
    });
    expect(button("Zezwól").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(84));
    await act(async () => {
      window.innerWidth = 1280;
      window.dispatchEvent(new Event("resize"));
    });
    expect(button("Zezwól").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(600));
    expect(button("Zezwól").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(150));
    expect(button("Zezwól").disabled).toBe(false);
  });
  it("syncs the short-answer countdown bar to remaining time after remounting", async () => {
    set(noticeFixture("#/?notices=short"), { shortLeft: () => 3000 });
    await cards();
    const clock = host.querySelector<HTMLElement>(".nz-clock")!;
    expect(clock.style.getPropertyValue("--nz-clock-delay")).toBe("-5000ms");
  });
  it("uses quiet buttons for Open on ordinary approval/question and Mark as read, and plain Open on truncated approval", async () => {
    const all = noticeFixture("#/?notices=all");
    set(all);
    await cards();
    const n1Open = [...host.querySelectorAll('[data-id="n1"] button')].find((b) => b.textContent === "Otwórz")!;
    const n2Open = [...host.querySelectorAll('[data-id="n2"] button')].find((b) => b.textContent === "Otwórz")!;
    expect(n1Open.classList.contains("btn-quiet")).toBe(true);
    expect(n2Open.classList.contains("btn-quiet")).toBe(true);

    const cutApproval = { ...all, rows: [{ ...all.rows[0], cut: true }] };
    set(cutApproval);
    await cards();
    const cutOpen = [...host.querySelectorAll('[data-id="n1"] button')].find((b) => b.textContent === "Otwórz")!;
    expect(cutOpen.classList.contains("btn-ghost")).toBe(true);
    expect(cutOpen.classList.contains("btn-quiet")).toBe(false);

    set(all, { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={settings} />);
    expect(button("Oznacz jako przeczytane").classList.contains("btn-quiet")).toBe(true);
  });
  it("renders system icons (not an agent Stworek) for update: and restart: notices", async () => {
    const base = noticeFixture("#/?notices=all").rows[0];
    const rows = [
      { ...base, id: "update:2.0.9:1", chat: "update:2.0.9", kind: "finished" as const, part: "finished" as const, agent: "", name: "Po aktualizacji do 2.0.9", request: "", command: "", answers: [] },
      { ...base, id: "restart:1:2", chat: "restart:1", kind: "finished" as const, part: "finished" as const, agent: "", name: "Po restarcie Deska", request: "", command: "", answers: [] },
    ];
    set({ locked: false, rows, dots: [] }, { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={settings} />);
    expect(host.querySelectorAll(".ns .nz-face svg")).toHaveLength(2);
    expect(host.querySelectorAll(".ns .nz-face-agent")).toHaveLength(0);
  });
  it("classifies PL and EN error toasts as bad without misclassifying success messages", () => {
    for (const msg of ["Could not save: EACCES", "The answer could not be sent. Try again.", "Failed to download model", "Cannot discard file", "Error: timeout", "Nie udało się zapisać", "Nie ma już tego bota", "Ta prośba jest już nieaktualna."]) {
      expect(toastTone(msg)).toBe("bad");
    }
    for (const msg of ["Skopiowano ścieżkę", "Uśpiono sesję „Filtry zamówień”", "Podsumowanie tygodnia jest zapisane. Bez błędów."]) {
      expect(toastTone(msg)).toBe("ok");
    }
  });
  it("sums up what came while the owner was away", async () => {
    set(noticeFixture("#/?notices=back"));
    await cards();
    expect(host.textContent).toContain("Gdy Cię nie było2 godz. 10 min");
    expect(host.textContent).toContain("Na Ciebie czekają 4 sprawy. Skończonych prac: 5.");
    await click("Zobacz wszystko");
    expect(notices.act).toHaveBeenCalledWith({ act: "back" });
    expect(notices.setBoxOpen).toHaveBeenCalledWith(true);
  });
});

describe("a routine that did not finish", () => {
  const failed = (id: string) => ({ ...noticeFixture("#/?notices=all"), rows: [{ ...noticeFixture("#/?notices=all").rows[0], id, chat: "bot:bot-1", kind: "failed" as const, part: "waiting" as const, card: true, request: "", text: "Spóźnione, Mac spał. boom" }] });

  it("has a button that runs the bot now and opens its conversation", async () => {
    set(failed("bot:run-1"));
    await cards();
    expect(button("Uruchom teraz").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(800));
    await click("Uruchom teraz");
    expect(run).toHaveBeenCalledWith("bot-1", "run-1");
    expect(notices.open).toHaveBeenCalledWith("bot:bot-1");
  });

  it("passes the run id when opening a bot run notice", async () => {
    set(failed("bot:run-1"));
    await cards();
    await act(async () => vi.advanceTimersByTime(800));
    await click("Otwórz");
    expect(notices.open).toHaveBeenCalledWith("bot:bot-1", "run-1");
  });

  it("says why it did not start, and opens no other bot", async () => {
    run.mockRejectedValueOnce("Nie ma już tego bota ani automatyzacji.");
    set(failed("bot:run-1"));
    await cards();
    await act(async () => vi.advanceTimersByTime(800));
    await click("Uruchom teraz");
    expect(toast).toHaveBeenCalledWith("Nie ma już tego bota ani automatyzacji.");
    expect(notices.open).not.toHaveBeenCalled();
  });

  it("has no such button for a failure that is not a run", async () => {
    set(failed("chat-1"));
    await cards();
    expect(button("Uruchom teraz")).toBeUndefined();
  });
});

it("a workflow in the list has its own sign and leads to its screen, not to a session", async () => {
  const base = noticeFixture("#/?notices=all").rows[0];
  const chat = "flow:/projects/shop\nnight\nrun-1";
  const row = { ...base, id: "word:1", chat, kind: "failed" as const, name: "Nocne błędy", agent: "", request: "", command: "", answers: [], part: "waiting" as const };
  set({ locked: false, rows: [row], dots: [chat] }, { boxOpen: true });
  await show(<NoticeBox locked={false} onSettings={settings} />);
  expect(host.querySelector(".nz-face svg")).not.toBeNull();
  expect(host.querySelector(".nz-face-agent")).toBeNull();
  await click("Otwórz workflow");
  expect(notices.open).toHaveBeenCalledWith(chat);
});

describe("the list under the bell", () => {
  it("has its parts with numbers, opens a conversation and marks the finished as read", async () => {
    set(noticeFixture("#/?notices=all"), { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={settings} />);
    expect([...host.querySelectorAll(".ns-title")].map((t) => t.textContent)).toEqual(["Czeka na Ciebie4", "Skończone5Oznacz jako przeczytane"]);
    await click("Koszyk na telefonie");
    expect(notices.open).toHaveBeenCalledWith("shop-cart");
    await click("Oznacz jako przeczytane");
    expect(notices.act).toHaveBeenCalledWith({ act: "readFinished" });
  });
  it("closes on Escape, says when it is empty and is not there while Desk is locked", async () => {
    set(noticeFixture("#/?notices=none"), { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={settings} />);
    expect(host.textContent).toContain("Nic na Ciebie nie czeka");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(notices.setBoxOpen).toHaveBeenCalledWith(false);
    await show(<NoticeBox locked onSettings={settings} />);
    expect(host.innerHTML).toBe("");
  });
  it("answers nothing for a moment after its requests have moved", async () => {
    const all = noticeFixture("#/?notices=all");
    set(all, { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={settings} />);
    expect(button("Zezwól").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(800));
    expect(button("Zezwól").disabled).toBe(false);
    set({ ...all, rows: [{ ...all.rows.find((r) => r.id === "n1")!, id: "n0", request: "n0", at: 1 }, ...all.rows] }, { boxOpen: true });
    await show(<NoticeBox locked={false} onSettings={() => {}} />);
    expect(button("Zezwól").disabled).toBe(true);
  });
});
