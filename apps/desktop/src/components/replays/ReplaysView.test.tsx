// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import {
  hasSuccessfulBrowserWork,
  REPLAY_CONSENT_WAIT_MS,
  REPLAY_VERSION,
  type AgentReplayDraft,
  type PlayStatus,
  type RecordDraft,
  type RecordState,
  type Replay,
  type ReplayTarget,
} from "@/lib/replay";
import { AgentBrowserSaveCard } from "./AgentSaveReplayDialog";
import { ReplaysView, type ReplayClient } from "./ReplaysView";

let root: Root;
let box: HTMLElement;

const target = (over: Partial<ReplayTarget> = {}): ReplayTarget => ({
  app: "com.example.sprzedaz",
  site: "nowhere",
  window: "Faktury",
  role: "AXButton",
  names: ["Eksportuj CSV"],
  ...over,
});

const baseReplay = (): Replay => ({
  version: REPLAY_VERSION,
  id: "raport-faktur",
  name: "Raport faktur dla księgowej",
  keys: "⌃⌥F",
  voice: "zrób raport faktur",
  steps: [
    { do: "open", app: "com.example.sprzedaz" },
    { do: "type", target: target({ role: "AXTextField", names: ["Miesiąc"] }), text: "grudzień 2026", ask: true, replace: true },
    { do: "press", target: target({ names: ["Eksportuj CSV"] }) },
    { do: "yourself", target: target({ role: "AXSecureTextField", names: ["Hasło do poczty"], secret: true }) },
    { do: "press", target: target({ names: ["Wyślij"] }) },
  ],
});

function makeMockClient(initial: Replay[]) {
  let recordings = initial.map((r) => structuredClone(r));
  let recordListener: ((s: RecordState) => void) | null = null;
  let playListener: ((s: PlayStatus) => void) | null = null;

  const client: ReplayClient = {
    list: vi.fn(async () => ({ recordings: recordings.map((r) => structuredClone(r)), broken: [] })),
    get: vi.fn(async (id: string) => structuredClone(recordings.find((r) => r.id === id)!)),
    save: vi.fn(async (rec: Replay) => {
      const idx = recordings.findIndex((r) => r.id === rec.id);
      if (idx >= 0) recordings[idx] = structuredClone(rec);
      else recordings = [structuredClone(rec), ...recordings];
    }),
    delete: vi.fn(async (id: string) => {
      recordings = recordings.filter((r) => r.id !== id);
    }),
    recordStart: vi.fn(async (): Promise<RecordState> => ({ active: true, stepCount: 0, steps: [] })),
    recordStop: vi.fn(async (): Promise<RecordDraft> => ({
      steps: [
        { index: 0, step: { do: "open", app: "com.example.sprzedaz" }, needsTarget: false, hasImage: false },
        { index: 1, step: { do: "press", target: target({ names: ["Eksportuj CSV"] }) }, needsTarget: false, hasImage: true },
      ],
      stoppedReason: "finished",
    })),
    recordState: vi.fn(async (): Promise<RecordState> => ({ active: false, stepCount: 0, steps: [] })),
    playStart: vi.fn(async (id: string): Promise<PlayStatus> => ({
      id,
      at: 4,
      total: 5,
      turn: { turn: "ask", kind: "send", label: "Wyślij", window: "Wiadomość" },
    })),
    playContinue: vi.fn(async (): Promise<PlayStatus> => ({
      id: "raport-faktur",
      at: 5,
      total: 5,
      turn: { turn: "done" },
    })),
    playStop: vi.fn(async () => {}),
    agentDraft: vi.fn(async (): Promise<AgentReplayDraft | null> => null),
    browserControls: vi.fn(async () => ({
      url: "https://nadaj.dpd.example/zlecenia/nowe",
      title: "Nowe zlecenie",
      controls: [{ role: "AXButton", name: "Potwierdź nadanie" }],
    })),
    openBrowserTab: vi.fn(async () => {}),
    onRecordState: vi.fn(async (cb: (s: RecordState) => void) => {
      recordListener = cb;
      return () => {
        recordListener = null;
      };
    }),
    onPlayStatus: vi.fn(async (cb: (s: PlayStatus) => void) => {
      playListener = cb;
      return () => {
        playListener = null;
      };
    }),
  };

  return {
    client,
    emitRecord: (s: RecordState) => recordListener?.(s),
    emitPlay: (s: PlayStatus) => playListener?.(s),
    saved: () => recordings,
  };
}

const findButton = (text: string) =>
  [...box.querySelectorAll("button")].find(
    (b) => b.textContent?.includes(text) || b.getAttribute("aria-label") === text,
  );

const clickButton = async (text: string) => {
  const btn = findButton(text);
  if (!btn) throw new Error(`Button not found: ${text}`);
  await act(async () => {
    btn.click();
  });
};

const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  box = document.body.appendChild(document.createElement("main"));
  root = createRoot(box);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  box.remove();
});

describe("ReplaysView", () => {
  it("records a new replay from the empty state and saves steps with password-exclusion notice", async () => {
    const mock = makeMockClient([]);
    const toast = vi.fn();
    await act(async () => {
      root.render(
        <ReplaysView
          tr={makeTr("pl")}
          toast={toast}
          client={mock.client}
          loadPermissions={async () => ({ supported: true, accessibility: true, screenRecording: true, inputMonitoring: true, reason: null })}
        />,
      );
    });

    expect(box.textContent).toContain("Pokaż raz, Desk powtórzy");
    await clickButton("Nagraj nową powtórkę");
    expect(box.textContent).toContain("Zanim zaczniesz nagrywać");
    await clickButton("Zacznij nagrywać");
    expect(mock.client.recordStart).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("Nagrywam");

    await act(async () => {
      mock.emitRecord({
        active: true,
        stepCount: 1,
        steps: [{ index: 0, step: { do: "open", app: "com.example.sprzedaz" }, needsTarget: false, hasImage: false }],
      });
    });
    expect(box.textContent).toContain("1 krok");

    await clickButton("Zakończ i zapisz");
    expect(mock.client.recordStop).toHaveBeenCalledWith(false);
    expect(mock.client.save).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("Haseł i kliknięć w samym Desku nie ma w nagraniu.");
  });

  it("enforces pre-start prompt for ask steps and 700 ms safety brake settle without 'Zawsze'", async () => {
    vi.useFakeTimers();
    const mock = makeMockClient([baseReplay()]);
    const toast = vi.fn();
    await act(async () => {
      root.render(<ReplaysView tr={makeTr("pl")} toast={toast} client={mock.client} />);
    });

    // Risky step displays informational badge and cannot be disabled.
    expect(box.textContent).toContain("Zawsze pyta o zgodę");
    await clickButton("Uruchom");
    expect(box.textContent).toContain("Przed startem");

    const monthInput = box.querySelector<HTMLInputElement>(".dialog input.field")!;
    await setInput(monthInput, "styczeń 2027");

    // Submit the "Przed startem" dialog
    const submitBtn = box.querySelector<HTMLButtonElement>('.dialog button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
    });
    expect(mock.client.playStart).toHaveBeenCalledWith("raport-faktur", { 1: "styczeń 2027" });

    // Safety brake card appears: no "Zawsze" button, and "Zezwól" stays disabled until 700 ms elapse.
    expect(box.textContent).toContain("Hamulec");
    expect(box.textContent).toContain("Zgoda jest na ten jeden raz.");
    expect(findButton("Zawsze")).toBeUndefined();
    const allowBtn = findButton("Zezwól")!;
    expect(allowBtn.disabled).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(REPLAY_CONSENT_WAIT_MS);
    });
    expect(allowBtn.disabled).toBe(false);

    await act(async () => {
      allowBtn.click();
    });
    expect(mock.client.playContinue).toHaveBeenCalledWith({ agree: true });
    expect(box.textContent).toContain("Gotowe");
  });

  it("handles missing target with Stage 4 'Pokaż nowy przycisk' confirmation and privacy-scoped 'Poproś agenta'", async () => {
    const mock = makeMockClient([baseReplay()]);
    const onAskAgent = vi.fn();
    await act(async () => {
      root.render(<ReplaysView tr={makeTr("pl")} toast={vi.fn()} client={mock.client} onAskAgent={onAskAgent} />);
    });

    await act(async () => {
      mock.emitPlay({ id: "raport-faktur", at: 2, total: 5, turn: { turn: "stop", why: "missing" } });
    });

    expect(box.textContent).toContain("Zatrzymano na kroku 3");
    expect(box.textContent).toContain("Nie znaleziono celu");

    // "Poproś agenta" shares ONLY the single step's target info — never typed values or password step.
    await clickButton("Poproś agenta");
    expect(onAskAgent).toHaveBeenCalledTimes(1);
    const prompt: string = onAskAgent.mock.calls[0][2];
    expect(prompt).toContain("Eksportuj CSV");
    expect(prompt).not.toContain("grudzień 2026");
    expect(prompt).not.toContain("Hasło");

    // "Pokaż nowy przycisk" opens confirmation before overwriting target name.
    await clickButton("Pokaż nowy przycisk");
    const newNameInput = box.querySelector<HTMLInputElement>('input[aria-label="Nowa nazwa celu"]')!;
    await setInput(newNameInput, "Pobierz CSV");
    await clickButton("Sprawdź zmianę");
    expect(box.textContent).toContain("„Pobierz CSV” zamiast „Eksportuj CSV”?");
    await clickButton("Zapamiętaj");

    const updated = mock.saved()[0];
    expect(updated.steps[2].do === "press" && updated.steps[2].target.names).toEqual(["Pobierz CSV"]);
  });

  it("shows browser replay origin badge, never retries on NoConfirmation, and keeps redacted PII defaults empty", async () => {
    const webTarget = (over: Partial<ReplayTarget> = {}): ReplayTarget => ({
      app: "desk-browser",
      site: { at: "https://nadaj.dpd.example" },
      window: "Nowe zlecenie",
      role: "AXTextField",
      names: ["Odbiorca"],
      web: true,
      ...over,
    });
    const browserReplay: Replay = {
      version: REPLAY_VERSION,
      id: "zlecenie-dpd",
      name: "Nowe zlecenie kuriera DPD",
      origin: { kind: "agent", agent: "claude", site: "nadaj.dpd.example" },
      engine: "browser",
      steps: [
        { do: "navigate", url: "https://nadaj.dpd.example/zlecenia/nowe", site: { at: "https://nadaj.dpd.example" }, reuseTab: false },
        { do: "type", target: webTarget(), text: "", ask: true, replace: true },
        { do: "select", target: webTarget({ role: "AXPopUpButton", names: ["Typ paczki"] }), value: "Standard", ask: true, options: ["Standard", "Paleta"] },
        { do: "press", target: webTarget({ role: "AXButton", names: ["Zatwierdź i wyślij zlecenie"] }) },
        { do: "verify", site: { at: "https://nadaj.dpd.example" }, expect: { kind: "text", text: "Zlecenie zostało utworzone" } },
      ],
    };
    const mock = makeMockClient([browserReplay]);
    mock.client.playStart = vi.fn(async (id: string): Promise<PlayStatus> => ({
      id,
      at: 4,
      total: 5,
      turn: { turn: "stop", why: "noconfirmation", expected: "Zlecenie zostało utworzone" },
    }));

    await act(async () => {
      root.render(<ReplaysView tr={makeTr("pl")} toast={vi.fn()} client={mock.client} />);
    });

    expect(box.textContent).toContain("Z agenta");
    expect(box.textContent).toContain("Przeglądarka (bez modelu)");
    await clickButton("Uruchom");
    expect(box.textContent).toContain("niezapisane");

    const input = box.querySelector<HTMLInputElement>(".dialog input.field")!;
    await setInput(input, "Anna Nowak");
    const submitBtn = box.querySelector<HTMLButtonElement>('.dialog button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
    });

    // Empty PII-redacted field must NEVER be saved back to disk as default hint!
    const savedStep1 = mock.saved()[0].steps[1];
    expect(savedStep1.do === "type" && savedStep1.text).toBe("");

    // NoConfirmation stops cleanly with "Otwórz kartę przeglądarki" and NO retry button.
    expect(box.textContent).toContain("Brak potwierdzenia na stronie");
    expect(box.textContent).toContain("nie kliknie drugi raz");
    expect(findButton("Kontynuuj")).toBeUndefined();
    await clickButton("Otwórz kartę przeglądarki");
    expect(mock.client.openBrowserTab).toHaveBeenCalledTimes(1);
  });

  it("saves an agent browser replay only after explicit confirmation in the wizard and detects mutating work only", async () => {
    expect(hasSuccessfulBrowserWork([{ kind: "tool", name: "mcp__desk__browser", input: '{"action":"snapshot"}', status: "ok" }])).toBe(false);
    expect(hasSuccessfulBrowserWork([{ kind: "tool", name: "mcp__desk__browser", input: '{"action":"click","text":"Wyślij"}', status: "error" }])).toBe(false);
    expect(hasSuccessfulBrowserWork([{ kind: "tool", name: "mcp__desk__browser", input: '{"action":"click","text":"Wyślij"}', status: "ok" }])).toBe(true);

    const mock = makeMockClient([]);
    const draft: AgentReplayDraft = {
      suggestedName: "Zlecenie DPD",
      site: "nadaj.dpd.example",
      agent: "claude",
      steps: [
        { do: "navigate", url: "https://nadaj.dpd.example/zlecenia/nowe", site: { at: "https://nadaj.dpd.example" }, reuseTab: false },
        {
          do: "type",
          target: { app: "desk-browser", site: { at: "https://nadaj.dpd.example" }, window: "DPD", role: "AXTextField", names: ["Odbiorca"], web: true },
          text: "",
          ask: true,
          replace: true,
        },
        { do: "verify", site: { at: "https://nadaj.dpd.example" }, expect: { kind: "text", text: "Zlecenie zostało utworzone" } },
      ],
      stepMeta: [{ stepIndex: 1, variableReason: "pii", redacted: true }],
      cleaned: [{ action: "click", reason: "backtrack", detail: "Anuluj" }],
      skippedReads: 4,
      hasVerify: true,
    };
    mock.client.agentDraft = vi.fn(async () => draft);
    const toast = vi.fn();

    await act(async () => {
      root.render(<AgentBrowserSaveCard chatId="seschat:dpd" agent="claude" tr={makeTr("pl")} toast={toast} client={mock.client} />);
    });

    await clickButton("Zapisz jako powtórkę");
    expect(box.textContent).toContain("Dane klienta ukryte");
    expect(box.textContent).toContain("pominięto 1 pomyłek i 4 podglądów strony");

    await clickButton("Zapisz powtórkę");
    expect(mock.client.save).toHaveBeenCalledTimes(1);
    const saved = mock.saved()[0];
    expect(saved.engine).toBe("browser");
    expect(saved.origin?.kind).toBe("agent");
    expect(saved.steps.length).toBe(3);
  });
});
