import { describe, expect, it } from "vitest";
import {
  diffPlanCards,
  findPlanVersionInTexts,
  formatPlanReply,
  isPlanSchemat,
  layoutSchemat,
  parseChatCard,
  type SchematCard,
} from "@desk2/protocol";

const PLAN_V1 = {
  karta: "schemat",
  tytul: "Wspólna pamięć projektu",
  tryb: "plan",
  wersja: 1,
  artefaktId: "plan-pamiec-1",
  wezly: [
    { id: "panel", nazwa: "Panel pamięci", opis: "UI w panelu bocznym", zmiana: "zmieniony", pliki: ["apps/desktop/src/MemoryPanel.tsx"] },
    { id: "store", nazwa: "Zapis lokalny", opis: "Plik projektu" },
    { id: "legacy", nazwa: "Stary eksport", opis: "Do usunięcia", zmiana: "usuniety" },
  ],
  linie: [
    ["panel", "store", "zapisz", "zmieniony"],
    ["store", "legacy", "usuwamy", "usuniety"],
  ],
  pytania: [
    {
      id: "q1",
      gdzie: "Telefon",
      pytanie: "Czy telefon może edytować?",
      opcje: ["Tylko odczyt", "Pełna edycja"],
      polecane: "Tylko odczyt",
      powod: "Bez konfliktów zapisu.",
    },
  ],
};

describe("plan schemat protocol", () => {
  it("parses valid plan schemat and rejects unsafe paths or invalid polecane", () => {
    const ok = parseChatCard(JSON.stringify(PLAN_V1));
    expect(ok.status).toBe("ok");
    if (ok.status === "ok" && ok.card.karta === "schemat") {
      expect(isPlanSchemat(ok.card)).toBe(true);
      expect(ok.card.wersja).toBe(1);
      expect(ok.card.pytania?.[0]?.polecane).toBe("Tylko odczyt");
    }

    const badPath = parseChatCard(JSON.stringify({
      ...PLAN_V1,
      wezly: [{ id: "a", nazwa: "A", opis: "B", pliki: ["../secret.env"] }],
      linie: [],
    }));
    expect(badPath.status).toBe("invalid");

    const badRec = parseChatCard(JSON.stringify({
      ...PLAN_V1,
      pytania: [{ id: "q1", gdzie: "X", pytanie: "Y", opcje: ["Tak", "Nie"], polecane: "Może" }],
    }));
    expect(badRec.status).toBe("invalid");
  });

  it("computes deterministic DAG layout without external binaries", () => {
    const parsed = parseChatCard(JSON.stringify(PLAN_V1));
    expect(parsed.status).toBe("ok");
    if (parsed.status !== "ok" || parsed.card.karta !== "schemat") return;
    const layout = layoutSchemat(parsed.card);
    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(2);
    expect(layout.width).toBeGreaterThan(200);
    expect(layout.height).toBeGreaterThan(100);
  });

  it("computes v1 -> v2 diff and formats feedback/approval replies", () => {
    const v1 = PLAN_V1 as unknown as SchematCard;
    const v2: SchematCard = {
      ...v1,
      wersja: 2,
      wezly: [
        v1.wezly[0]!,
        { id: "filter", nazwa: "Filtr sekretów", opis: "Blokuje klucze", zmiana: "nowy" },
        v1.wezly[1]!,
      ],
      linie: [
        ["panel", "filter", "sprawdź", "nowy"],
        ["filter", "store", "zapisz", "nowy"],
      ],
      pytania: [],
    };
    const diff = diffPlanCards(v1, v2);
    expect(diff.addedNodes).toEqual(["filter"]);
    expect(diff.removedNodes).toEqual(["legacy"]);
    expect(diff.resolvedQuestions).toEqual(["q1"]);

    const feedback = formatPlanReply(v2, { "node:filter": "Dodaj test na tokeny." }, {}, "pl");
    expect(feedback).toContain("Uwagi do planu");
    expect(feedback).toContain("[Węzeł: Filtr sekretów] Dodaj test na tokeny.");

    const approval = formatPlanReply(v1, {}, { q1: "Tylko odczyt" }, "pl");
    expect(approval).toContain("Zatwierdzam plan");
    expect(approval).toContain("- Telefon: Tylko odczyt");
  });

  it("resolves previous plan version v1 from conversation turns for v1 -> v2 diff", () => {
    const v2 = {
      ...PLAN_V1,
      wersja: 2,
      wezly: [
        PLAN_V1.wezly[0]!,
        { id: "filter", nazwa: "Filtr sekretów", opis: "Blokuje klucze", zmiana: "nowy" },
        PLAN_V1.wezly[1]!,
      ],
      linie: [
        ["panel", "filter", "sprawdź", "nowy"],
        ["filter", "store", "zapisz", "nowy"],
      ],
      pytania: [],
    };
    const conversationTexts = [
      `Oto pierwsza wersja planu:\n\`\`\`desk-karta\n${JSON.stringify(PLAN_V1)}\n\`\`\``,
      `Poprawiony plan po uwagach:\n\`\`\`desk-karta\n${JSON.stringify(v2)}\n\`\`\``,
    ];
    const resolvedV1 = findPlanVersionInTexts(conversationTexts, "plan-pamiec-1", 1);
    expect(resolvedV1).not.toBeNull();
    expect(resolvedV1?.wersja).toBe(1);
    const diff = diffPlanCards(resolvedV1!, v2 as unknown as SchematCard);
    expect(diff.hasChanges).toBe(true);
    expect(diff.addedNodes).toEqual(["filter"]);
    expect(diff.removedNodes).toEqual(["legacy"]);
    expect(diff.resolvedQuestions).toEqual(["q1"]);
  });
});
