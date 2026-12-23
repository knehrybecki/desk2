// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionDetails } from "@/lib/chatModel";
import { QuestionBar } from "./QuestionBar";

vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));

const ask = (id: string): PermissionDetails => ({ id, tool: "AskUserQuestion", summary: JSON.stringify({ questions: [
  { question: "Która baza?", header: "Baza", options: [{ label: "pg", description: "duża" }, { label: "sqlite" }] },
  { question: "Jakie flagi?", multiSelect: true, options: [{ label: "a" }, { label: "b" }] },
] }) });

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
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
const click = (text: string) => act(async () => button(text).click());
const type = (n: number, text: string) => act(async () => {
  const field = host.querySelectorAll<HTMLInputElement>(".question-own")[n];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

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
    expect(button("pg").textContent).toContain("duża");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("nothing for an approval", async () => {
    await show({ id: "p", tool: "Bash", summary: "ls" });
    expect(host.querySelector(".questions")).toBeNull();
  });

  it("sends a part of the answers, and one choice replaces another only in a single one", async () => {
    await show(ask("part"));
    expect(button("Wyślij").disabled).toBe(true);
    await click("a");
    await click("b");
    await click("Wyślij");
    expect(onAnswer).toHaveBeenLastCalledWith("part", { "Jakie flagi?": "a, b" });
    await click("pg");
    await click("sqlite");
    await type(0, "albo inna");
    await click("Wyślij");
    expect(onAnswer).toHaveBeenLastCalledWith("part", { "Która baza?": "sqlite, albo inna", "Jakie flagi?": "a, b" });
  });

  it("keeps the answers when folded and when the owner goes to another conversation", async () => {
    await show(ask("kept"));
    await click("sqlite");
    await type(1, "żadne");
    await act(async () => host.querySelector<HTMLButtonElement>(".questions-head")!.click());
    expect(host.querySelector<HTMLElement>(".questions-list")!.hidden).toBe(true);
    await show(ask("kept"), "c2");
    expect(button("sqlite").getAttribute("aria-pressed")).toBe("false");
    await show(ask("kept"));
    expect(host.querySelector<HTMLElement>(".questions-list")!.hidden).toBe(true);
    expect(button("sqlite").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelectorAll<HTMLInputElement>(".question-own")[1].value).toBe("żadne");
  });

  it("goes away once answered, and nothing stays", async () => {
    await show(ask("done"));
    await click("pg");
    await show(null);
    expect(host.querySelector(".questions-slot")!.hasAttribute("data-leaving")).toBe(true);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(host.querySelector(".questions-slot")).toBeNull();
  });

  it("stays with the answers and says so when they did not get there", async () => {
    onAnswer.mockResolvedValueOnce(false);
    await show(ask("lost"));
    await click("pg");
    await click("Wyślij");
    expect(host.querySelector("[role=alert]")!.textContent).toContain("Nie udało się");
    expect(button("pg").getAttribute("aria-pressed")).toBe("true");
    expect(button("Wyślij").disabled).toBe(false);
  });

  it("rejects, and only shows a question that the terminal asks", async () => {
    await show(ask("no"));
    await click("Odrzuć");
    expect(onReject).toHaveBeenCalledWith("no");
    await show(ask("terminal"), "c3", true);
    expect(host.textContent).toContain("odpowiesz w Terminalu");
    expect(host.querySelector(".question-own")).toBeNull();
    expect(button("pg").closest("fieldset")!.disabled).toBe(true);
  });
});
