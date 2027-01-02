// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { computer, type ComputerUndoStep } from "@/lib/computer";
import { setPrefs } from "@/state/prefs";
import { ComputerUndoPanel, undoableStepIds } from "./ComputerUndoPanel";

let root: Root;
let host: HTMLDivElement;

const sampleSteps: ComputerUndoStep[] = [
  {
    id: "s3",
    sessionId: "chat-1",
    kind: "type",
    title: "Wpisanie tekstu w polu „Notatka”",
    appLabel: "Kalendarz",
    oldPreview: "puste",
    newPreview: "Oferta wysłana",
    reversible: true,
    state: "done",
    timestampMs: 1700000003000,
  },
  {
    id: "s2",
    sessionId: "chat-1",
    kind: "brake",
    title: "Kliknięcie „Wyślij”",
    appLabel: "Poczta",
    reversible: false,
    brakeKind: "send",
    state: "brake",
    timestampMs: 1700000002000,
  },
  {
    id: "s1",
    sessionId: "chat-1",
    kind: "toggle",
    title: "Zaznaczenie „Rabat 5%”",
    appLabel: "Arkusz",
    reversible: true,
    state: "locked",
    timestampMs: 1700000001000,
  },
];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  setPrefs({ lang: "pl" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("computes undoable steps only up to the safety brake boundary", () => {
  expect(undoableStepIds(sampleSteps)).toEqual(["s3"]);
});

it("renders brake boundary and runs verified undo", async () => {
  const onStepsChange = vi.fn();
  vi.spyOn(computer, "undoStep").mockResolvedValue({
    verified: true,
    undoneCount: 1,
    stoppedAtBrake: false,
    message: "Cofnięto i sprawdzone (1 krok).",
    steps: sampleSteps.map((s) => (s.id === "s3" ? { ...s, state: "undone" } : s)),
  });

  await act(async () => {
    root.render(<ComputerUndoPanel steps={sampleSteps} onStepsChange={onStepsChange} sessionId="chat-1" />);
  });

  expect(host.textContent).toContain("Granica cofania");
  expect(host.textContent).toContain("Nie da się cofnąć — wymagało zgody hamulca");

  const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Cofnij ostatni"),
  );
  expect(btn).toBeTruthy();

  await act(async () => {
    btn!.click();
  });

  expect(computer.undoStep).toHaveBeenCalledWith("s3", "chat-1");
  expect(onStepsChange).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Cofnięto i sprawdzone");
});

it("shows manual check warning when window changed during undo", async () => {
  const onStepsChange = vi.fn();
  vi.spyOn(computer, "undoAll").mockResolvedValue({
    verified: false,
    undoneCount: 0,
    stoppedAtBrake: false,
    failedStepId: "s3",
    message: "Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie.",
    steps: sampleSteps.map((s) => (s.id === "s3" ? { ...s, state: "failed" } : s)),
  });

  await act(async () => {
    root.render(<ComputerUndoPanel steps={sampleSteps} onStepsChange={onStepsChange} sessionId="chat-1" />);
  });

  const btnAll = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Cofnij całe zadanie"),
  );
  await act(async () => {
    btnAll!.click();
  });

  expect(computer.undoAll).toHaveBeenCalledWith("chat-1");
  expect(host.textContent).toContain("Nie udało się cofnąć automatycznie — okno się zmieniło, sprawdź ręcznie");
});
