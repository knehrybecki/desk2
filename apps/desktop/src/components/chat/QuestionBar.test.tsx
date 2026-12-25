// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionDetails } from "@/lib/chatModel";
import { QuestionBar } from "./QuestionBar";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

const request = (id: string, questions: unknown[]): PermissionDetails => ({ id, tool: "AskUserQuestion", summary: JSON.stringify({ questions }) });
const ask = (id: string) => request(id, [
  { question: "Która baza?", header: "Baza", options: [{ label: "pg", description: "duża" }, { label: "sqlite" }] },
  { question: "Jakie flagi?", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
]);
const plain = (id: string) => request(id, [
  { question: "Koszyk ma pamiętać?", header: "Koszyk", options: [{ label: "Tak (Zalecane)", description: "klient nie traci" }, { label: "Nie" }] },
  { question: "Dopisać testy?", header: "Testy", options: [{ label: "Tak (Zalecane)", description: "były błędy" }, { label: "Nie" }] },
]);
const consent = (id: string) => request(id, [
  { question: "Czy mam opublikować stronę?", header: "Zgoda", options: [{ label: "Opublikuj", description: "zmieni się dla wszystkich" }, { label: "Nie teraz" }] },
  { question: "Czy koszyk ma pamiętać?", options: [{ label: "Tak (Zalecane)" }, { label: "Nie" }] },
  { question: "Czy dopisać testy?", options: [{ label: "Tak (Zalecane)" }, { label: "Nie" }] },
]);

let root: Root;
let host: HTMLDivElement;
const onAnswer = vi.fn(async (_id: string, _answers: Record<string, string>) => true);
const onReject = vi.fn();
const show = (pending: PermissionDetails | null, threadId = "c1", mirror = false) => act(async () => root.render(
  <div className="composer-wrap">
    <QuestionBar key={threadId} threadId={threadId} pending={pending} mirror={mirror} onAnswer={onAnswer} onReject={onReject} />
    <div className="composer"><textarea /></div>
  </div>,
));
/** By what it says, without the number in front of an option. */
const buttons = (text: string) => [...host.querySelectorAll("button")].filter((b) => b.textContent!.replace(/^\d((Przytrzymaj:|Potwierdź:) )?/, "").startsWith(text) || b.textContent!.startsWith(text));
const button = (text: string, n = 0) => buttons(text)[n];
/** A click of a mouse carries its count; one of a screen reader does not. */
const click = (text: string, n = 0) => act(async () => { button(text, n).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
const press = (el: Element, type: string, init: object = {}) => act(async () => {
  el.dispatchEvent(type.startsWith("key") ? new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }) : new PointerEvent(type, { bubbles: true, button: 0, ...init }));
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const type = (n: number, text: string) => act(async () => {
  const field = host.querySelectorAll<HTMLInputElement>(".question-own")[n];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const pressed = (text: string, n = 0) => button(text, n).getAttribute("aria-pressed");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  onAnswer.mockClear();
  onReject.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("the questions above the message field", () => {
  it("shows them all with the descriptions, and leaves the cursor where it is", async () => {
    await show(null);
    host.querySelector("textarea")!.focus();
    await show(ask("shown"));
    expect(host.textContent).toContain("Która baza?");
    expect(host.textContent).toContain("Jakie flagi?");
    expect(host.textContent).toContain("{n} pytania".replace("{n}", "2"));
    expect(button("pg").textContent).toContain("duża");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("nothing for an approval", async () => {
    await show({ id: "p", tool: "Bash", summary: "ls" });
    expect(host.querySelector(".questions")).toBeNull();
  });

  it("sends two plain choices by themselves after a moment, under the names the agent gave", async () => {
    await show(plain("auto"));
    await click("Tak");
    await wait(10_000);
    expect(onAnswer).not.toHaveBeenCalled();
    await click("Nie", 1);
    expect(host.textContent).toContain("Wysyłam za 4 s");
    await wait(3900);
    expect(onAnswer).not.toHaveBeenCalled();
    await wait(200);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("auto", { "Koszyk ma pamiętać?": "Tak (Zalecane)", "Dopisać testy?": "Nie" });
  });

  it("does not send after Cofnij, Escape, a typed word or leaving the conversation", async () => {
    await show(plain("undo"));
    await click("Tak");
    await click("Tak", 1);
    await click("Cofnij");
    await wait(5000);
    await click("Nie");
    await press(button("Nie"), "keydown", { key: "Escape" });
    await wait(5000);
    expect(host.querySelector(".questions-list")).not.toBeNull();
    await click("Tak");
    await type(0, "a");
    await wait(5000);
    await click("Nie", 1);
    await click("Tak");
    await show(plain("undo"), "c2");
    await wait(5000);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("gives no consent for a click, a short press, a short Enter or a digit", async () => {
    await show(consent("held"));
    await click("Opublikuj");
    await press(button("Opublikuj"), "pointerdown");
    await wait(500);
    await press(button("Opublikuj"), "pointerup");
    await press(button("Opublikuj"), "keydown", { key: "Enter" });
    await press(button("Opublikuj"), "keyup", { key: "Enter" });
    await press(button("Nie teraz"), "keydown", { key: "1" });
    expect(document.activeElement).toBe(button("Opublikuj"));
    await wait(2000);
    expect(pressed("Opublikuj")).toBe("false");
    expect(host.textContent).toContain("zmieni się dla wszystkich");
  });

  it("gives it for a held press, mouse or Space, and takes it back with one click", async () => {
    await show(consent("given"));
    await press(button("Opublikuj"), "pointerdown");
    await wait(800);
    expect(pressed("Opublikuj")).toBe("true");
    await click("Opublikuj");
    expect(pressed("Opublikuj")).toBe("false");
    await press(button("Opublikuj"), "keydown", { key: " " });
    await wait(800);
    expect(pressed("Opublikuj")).toBe("true");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("says what the safety brake lets through, and that it asks when Desk saw no press", async () => {
    const pending = (id: string) => request(id, [{ question: "Wydać 2.0.13 w me/app?", header: "Zgoda", options: [{ label: "Opublikuj 2.0.13" }, { label: "Nie teraz" }] }]);
    const onHold = vi.fn(async (_id: string, _question: string, _option: string) => true);
    const bar = (id: string, hold?: typeof onHold) => act(async () => root.render(<QuestionBar threadId={`brake-${id}`} pending={pending(id)} mirror={false} onAnswer={onAnswer} onReject={onReject} onHold={hold} />));
    await bar("b1", onHold);
    expect(host.textContent).toContain("Desk przepuści: publikacja (2.0.13, me/app), przez 12 godzin.");
    await press(button("Opublikuj"), "pointerdown");
    await wait(800);
    expect(onHold).toHaveBeenCalledWith("b1", "Wydać 2.0.13 w me/app?", "Opublikuj 2.0.13");
    expect(host.textContent).toContain("Desk przepuści");
    onHold.mockResolvedValue(false);
    await bar("b2", onHold);
    await press(button("Opublikuj"), "pointerdown");
    await wait(800);
    expect(host.textContent).toContain("Hamulec bezpieczeństwa i tak zapyta przed wykonaniem.");
    // An agent or a computer without it hears nothing about the brake.
    await bar("b3");
    expect(host.textContent).not.toMatch(/przepuści|Hamulec/);
  });

  it("lets a screen reader confirm with a second click", async () => {
    await show(consent("reader"));
    await act(async () => button("Opublikuj").click());
    expect(button("Opublikuj").textContent).toContain("Potwierdź:");
    await act(async () => button("Opublikuj").click());
    expect(pressed("Opublikuj")).toBe("true");
  });

  it("picks the recommended ones without the consent", async () => {
    await show(consent("rec"));
    await click("Zaznacz polecane (bez zgód)");
    expect(pressed("Opublikuj")).toBe("false");
    expect(pressed("Tak")).toBe("true");
    expect(pressed("Tak", 1)).toBe("true");
    await wait(5000);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("sends a part of the answers, and one choice replaces another only in a single one", async () => {
    await show(ask("part"));
    expect(button("Wyślij")).toBeUndefined();
    await click("a");
    await click("b");
    await click("Wyślij");
    expect(onAnswer).toHaveBeenLastCalledWith("part", { "Jakie flagi?": "a, b" });
    await click("pg");
    await click("sqlite");
    await type(0, "albo inna");
    expect(pressed("sqlite")).toBe("false");
    await click("Wyślij");
    expect(onAnswer).toHaveBeenLastCalledWith("part", { "Która baza?": "albo inna", "Jakie flagi?": "a, b" });
  });

  it("tells the agent which one was left for later", async () => {
    await show(plain("later"));
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".questions-icon")[1].click());
    await click("Nie");
    await wait(4000);
    expect(onAnswer).toHaveBeenLastCalledWith("later", { "Koszyk ma pamiętać?": "Nie", "Dopisać testy?": "Na później: zapytaj o to ponownie." });
  });

  it("keeps the answers when folded and when the owner goes to another conversation", async () => {
    await show(ask("kept"));
    await click("sqlite");
    await type(1, "żadne");
    await act(async () => host.querySelector<HTMLButtonElement>(".questions-fold")!.click());
    expect(host.querySelector(".questions-list")).toBeNull();
    await show(ask("kept"), "c2");
    expect(pressed("sqlite")).toBe("false");
    await show(ask("kept"));
    await act(async () => host.querySelector<HTMLButtonElement>(".questions-folded")!.click());
    expect(pressed("sqlite")).toBe("true");
    expect(host.querySelectorAll<HTMLInputElement>(".question-own")[1].value).toBe("żadne");
  });

  it("goes away once answered, and nothing stays", async () => {
    await show(ask("done"));
    await click("pg");
    await show(null);
    expect(host.querySelector(".questions-slot")!.hasAttribute("data-leaving")).toBe(true);
    await wait(200);
    expect(host.querySelector(".questions-slot")).toBeNull();
  });

  it("stays with the answers and says so when they did not get there", async () => {
    onAnswer.mockResolvedValueOnce(false);
    await show(ask("lost"));
    await click("pg");
    await click("Wyślij");
    expect(host.querySelector("[role=alert]")!.textContent).toContain("Nie udało się");
    expect(pressed("pg")).toBe("true");
    await click("Spróbuj ponownie");
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it("rejects, and only shows a question that the terminal asks", async () => {
    await show(ask("no"));
    await click("Odrzuć");
    expect(onReject).toHaveBeenCalledWith("no");
    await show(consent("terminal"), "c3", true);
    expect(host.textContent).toContain("odpowiesz w Terminalu");
    expect(host.querySelector(".question-own")).toBeNull();
    expect(host.querySelector(".question-hold")).toBeNull();
    expect(button("Opublikuj").closest("fieldset")!.disabled).toBe(true);
  });
});
