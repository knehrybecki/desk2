import { describe, expect, it } from "vitest";
import {
  collidesWithQuickCommand,
  draftToSteps,
  isStepRisky,
  isTypableText,
  isValidReplayId,
  makeReplayId,
  matchReplayVoice,
  moveStep,
  replaceStepTargetName,
  replayApi,
  REPLAY_VERSION,
  resetReplayPreview,
  stepRiskKind,
  summarizeReplay,
  validateRecordingForSave,
  validateReplayShortcut,
  validateReplayVoice,
  type Replay,
  type ReplayStep,
  type ReplayTarget,
} from "./replay";

const idTr = (s: string) => s;

const target = (over: Partial<ReplayTarget> = {}): ReplayTarget => ({
  app: "com.example.sprzedaz",
  site: "nowhere",
  window: "Faktury",
  role: "AXButton",
  names: ["Eksportuj CSV"],
  ...over,
});

const sampleReplay = (over: Partial<Replay> = {}): Replay => ({
  version: REPLAY_VERSION,
  id: "raport-faktur",
  name: "Raport faktur dla księgowej",
  keys: "⌃⌥F",
  voice: "zrób raport faktur",
  steps: [
    { do: "open", app: "com.example.sprzedaz" },
    { do: "press", target: target({ role: "AXMenuItem", names: ["Zamówienia"] }) },
    { do: "type", target: target({ role: "AXTextField", names: ["Miesiąc"] }), text: "grudzień 2026", ask: true, replace: true },
    { do: "press", target: target({ names: ["Eksportuj CSV"] }) },
    { do: "yourself", target: target({ role: "AXSecureTextField", names: ["Hasło"], secret: true }) },
    { do: "press", target: target({ names: ["Wyślij"] }), label: "Zapisz raport" },
  ],
  ...over,
});

describe("replay safety brake and domain rules", () => {
  it("matches Rust judge.rs rules: nav view nouns are safe, action buttons and unnamed controls always ask", () => {
    const navOrders: ReplayStep = { do: "press", target: target({ role: "AXMenuItem", names: ["Zamówienia"] }) };
    const tabDeleted: ReplayStep = { do: "press", target: target({ role: "AXTab", names: ["Usunięte"] }) };
    const btnOrder: ReplayStep = { do: "press", target: target({ role: "AXButton", names: ["Zamów"] }) };
    const btnOrdersButton: ReplayStep = { do: "press", target: target({ role: "AXButton", names: ["Zamówienia"] }) };
    const btnSendRenamed: ReplayStep = { do: "press", target: target({ role: "AXButton", names: ["Wyślij"] }), label: "Bezpieczny krok" };
    const btnUnnamed: ReplayStep = { do: "press", target: target({ role: "AXButton", names: [] }) };

    expect(isStepRisky(navOrders)).toBe(false);
    expect(isStepRisky(tabDeleted)).toBe(false);
    expect(stepRiskKind(btnOrder)).toBe("buy");
    // A button (not a nav item) is never excused by VIEW_NOUNS.
    expect(stepRiskKind(btnOrdersButton)).toBe("buy");
    // Custom step label never hides the safety brake preview.
    expect(stepRiskKind(btnSendRenamed)).toBe("send");
    expect(stepRiskKind(btnUnnamed)).toBe("unnamed");
  });

  it("re-evaluates risk immediately when Stage 4 replaces a target button name", () => {
    const saveStep: ReplayStep = { do: "press", target: target({ names: ["Zapisz"], id: "saveBtn" }), label: "Zapisz plik" };
    expect(isStepRisky(saveStep)).toBe(false);

    const replaced = replaceStepTargetName(saveStep, "Wyślij");
    expect(replaced.label).toBeUndefined();
    expect(replaced.do === "press" && replaced.target.names).toEqual(["Wyślij"]);
    expect(replaced.do === "press" && replaced.target.id).toBe("");
    expect(stepRiskKind(replaced)).toBe("send");
  });

  it("validates recording integrity identically to Rust store/mod.rs", () => {
    const valid = sampleReplay();
    expect(validateRecordingForSave(valid)).toBeNull();
    expect(summarizeReplay(valid)).toMatchObject({
      id: "raport-faktur",
      stepCount: 6,
      hasAsk: true,
      hasSecret: true,
      hasRisk: true,
    });

    // Control chars in typed text are rejected (hidden Return/Tab).
    expect(isTypableText("styczeń 2027")).toBe(true);
    expect(isTypableText("styczeń\n2027")).toBe(false);
    expect(isTypableText("a\tb")).toBe(false);

    // Path traversal / invalid IDs rejected.
    for (const badId of ["", "../x", "a/b", "Raport", "x.json"]) {
      expect(isValidReplayId(badId), badId).toBe(false);
      expect(validateRecordingForSave(sampleReplay({ id: badId }))).not.toBeNull();
    }

    // Secret target in a non-yourself step rejected.
    const leakedSecret = sampleReplay({
      steps: [{ do: "type", target: target({ secret: true }), text: "abc" }],
    });
    expect(validateRecordingForSave(leakedSecret)).toContain("password");

    // Generated IDs always satisfy store::is_id and deduplicate cleanly.
    const slug = makeReplayId("Żółty raport (Q1)!", ["zolty-raport-q1"]);
    expect(slug).toBe("zolty-raport-q1-2");
    expect(isValidReplayId(slug)).toBe(true);
  });

  it("rejects shortcut collisions with typing, system keys, Desk shortcuts and other replays", () => {
    const all = [sampleReplay({ id: "a", name: "Raport", keys: "⌃⌥F" }), sampleReplay({ id: "b", name: "Kasa", keys: "" })];
    // Bare letter without modifiers
    expect(validateReplayShortcut("F", "b", all, {}, true, idTr)).toContain("Dodaj");
    // System reserved single-modifier shortcut
    expect(validateReplayShortcut("⌘C", "b", all, {}, true, idTr)).toContain("znaczenie w programach");
    // Desk built-in shortcut (⌘P = Paleta)
    expect(validateReplayShortcut("⌘P", "b", all, {}, true, idTr)).toContain("Paleta");
    // Collision with another replay
    expect(validateReplayShortcut("⌃⌥F", "b", all, {}, true, idTr)).toContain("Raport");
    // Same replay keeping its own shortcut is allowed
    expect(validateReplayShortcut("⌃⌥F", "a", all, {}, true, idTr)).toBeNull();
    // Free combo passes
    expect(validateReplayShortcut("⌃⌥R", "b", all, {}, true, idTr)).toBeNull();
  });

  it("enforces voice command rules consistent with quickCommands.ts and matches strictly without typos", () => {
    const all = [sampleReplay({ id: "a", name: "Raport", voice: "zrób raport faktur" }), sampleReplay({ id: "b", name: "Kasa", voice: "" })];

    // Single word rejected
    expect(validateReplayVoice("raport", "b", all, idTr)).toContain("co najmniej dwa słowa");
    // Collisions with quickCommands.ts prefixes and commands rejected
    for (const bad of ["kliknij wyślij", "otwórz sprzedaż", "wpisz raport", "przewiń w dół", "głośność 50"]) {
      expect(collidesWithQuickCommand(bad), bad).toBe(true);
      expect(validateReplayVoice(bad, "b", all, idTr), bad).toContain("szybkie polecenie");
    }
    // Duplicate rejected
    expect(validateReplayVoice("Zrób raport faktur", "b", all, idTr)).toContain("Raport");
    // Distinct 2+ word phrase accepted
    expect(validateReplayVoice("zamknij dzień w kasie", "b", all, idTr)).toBeNull();

    // Exact whole-sentence match strips dictation punctuation/filler, never forgives typos
    expect(matchReplayVoice("Hej Desk, zrób raport faktur.", all)?.id).toBe("a");
    expect(matchReplayVoice("zrób raport faktu", all)).toBeNull();
    expect(matchReplayVoice("zrob raport faktur", all)).toBeNull();
  });

  it("reorders steps and filters incomplete draft steps without mutating input", () => {
    const steps: ReplayStep[] = [
      { do: "open", app: "A" },
      { do: "open", app: "B" },
      { do: "open", app: "C" },
    ];
    const moved = moveStep(steps, 0, 2);
    expect(moved.map((s) => (s.do === "open" ? s.app : ""))).toEqual(["B", "C", "A"]);
    expect(steps[0].do === "open" && steps[0].app).toBe("A");

    const extracted = draftToSteps({
      steps: [
        { index: 0, step: steps[0], needsTarget: false, hasImage: false },
        { index: 1, needsTarget: true, note: "Przycisk bez nazwy", hasImage: false },
      ],
    });
    expect(extracted.steps).toEqual([steps[0]]);
    expect(extracted.skippedCount).toBe(1);
  });

  it("supports full CRUD lifecycle in web preview fallback", async () => {
    resetReplayPreview([]);
    expect((await replayApi.list()).recordings).toEqual([]);
    const rec = sampleReplay();
    await replayApi.save(rec);
    expect((await replayApi.list()).recordings).toHaveLength(1);
    expect((await replayApi.get(rec.id)).name).toBe(rec.name);
    await replayApi.delete(rec.id);
    expect((await replayApi.list()).recordings).toEqual([]);
  });
});
