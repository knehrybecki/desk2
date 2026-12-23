import { describe, expect, it } from "vitest";
import type { Bot } from "@desk2/protocol";
import {
  appendBotMemoryBullet,
  buildBotSystemContext,
  extractBotLearnings,
  extractRoutineTask,
  formatMemoryBytes,
  formatNextCronRun,
  isNoActionRun,
  nextCronDate,
  parseBotMemory,
  parseBotMemoryCommand,
  removeBotMemoryLine,
} from "./botMemory";

describe("botMemory helpers", () => {
  it("parses, appends without duplicates, and removes MEMORY.md entries cleanly", () => {
    const initial = "# Notatki\n- Zawsze raportuj po polsku\n- Sprawdzaj gałąź main\n";
    const parsed = parseBotMemory(initial);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].text).toBe("Zawsze raportuj po polsku");
    expect(parsed.otherLines).toEqual(["# Notatki"]);

    const dup = appendBotMemoryBullet(initial, "zawsze raportuj po polsku");
    expect(dup.added).toBe(false);
    expect(dup.next).toBe(initial);

    const added = appendBotMemoryBullet(initial, "Priorytet: testy przed PR");
    expect(added.added).toBe(true);
    expect(added.next).toContain("- Priorytet: testy przed PR");

    const removed = removeBotMemoryLine(added.next, 1);
    expect(removed).not.toContain("Zawsze raportuj po polsku");
    expect(removed).toContain("Sprawdzaj gałąź main");
    expect(removed).toContain("# Notatki");
  });

  it("detects explicit Polish and English memory commands", () => {
    expect(parseBotMemoryCommand("zapamiętaj: wysyłaj raporty krótko")).toBe("wysyłaj raporty krótko");
    expect(parseBotMemoryCommand("Proszę zapamiętaj że repozytorium ma pnpm")).toBe("repozytorium ma pnpm");
    expect(parseBotMemoryCommand("Remember that staging uses port 4000")).toBe("staging uses port 4000");
    expect(parseBotMemoryCommand("nie zapomnij sprawdzić logów CI")).toBe("sprawdzić logów CI");
    expect(parseBotMemoryCommand("siema, co tam?")).toBeNull();
  });

  it("extracts routine task, computes next cron fire, and formats countdown", () => {
    const prompt = "Jestem asystentem.\n\nRutyna (Co 15 min): sprawdzaj Tensorfold\n\nRutyna (Codziennie 8:30): poranny brief";
    expect(extractRoutineTask(prompt, "*/15 * * * *")).toBe("sprawdzaj Tensorfold");
    expect(extractRoutineTask(prompt, "30 8 * * *")).toBe("poranny brief");
    expect(extractRoutineTask(prompt, "0 * * * *")).toBe("");

    const now = new Date(2026, 11, 22, 8, 15, 0).getTime();
    const next = nextCronDate("30 8 * * *", now);
    expect(next).not.toBeNull();
    expect(next!.getHours()).toBe(8);
    expect(next!.getMinutes()).toBe(30);
    expect(formatNextCronRun("30 8 * * *", now)).toBe("Za 15 min · 08:30");
  });

  it("detects quiet [NO_ACTION] runs and formats byte sizes", () => {
    expect(isNoActionRun("[NO_ACTION] Brak nowych zgłoszeń.")).toBe(true);
    expect(isNoActionRun("claude / sonnet / : Wybór ręczny\nTokeny: 12\nUwaga: wykorzystano co najmniej 80% budżetu tokenów.\n[brak_zmian] wszystko OK")).toBe(true);
    expect(isNoActionRun("claude / sonnet / : Wybór ręczny\nTokeny: 12\nAwaria. W logu jest też [NO_ACTION].")).toBe(false);
    expect(isNoActionRun("Awaria strony, treść zgłoszenia: [NO_ACTION]")).toBe(false);
    expect(isNoActionRun("Znaleziono 2 nowe PR do przeglądu")).toBe(false);
    expect(formatMemoryBytes(512)).toBe("512 B / 64 KB");
    expect(formatMemoryBytes(2048)).toBe("2,0 KB / 64 KB");
  });

  it("distills learnings from recent turns without duplicating existing memory", () => {
    const learnings = extractBotLearnings(
      [
        {
          id: "u1",
          role: "user",
          text: "zapamiętaj: zawsze sprawdzaj build przed mergem",
          attachments: [],
          at: 1,
        },
        {
          id: "a1",
          role: "agent",
          at: 2,
          blocks: [
            {
              kind: "text",
              text: "Podsumowanie:\n- Projekt używa Tauri 2 i React\n- Zawsze używaj pnpm zamiast npm\n- Krótkie",
            },
          ],
          running: false,
          interrupted: false,
          endedAt: 3,
          error: null,
        },
      ],
      "- Zawsze używaj pnpm zamiast npm\n",
    );
    expect(learnings).toContain("Projekt używa Tauri 2 i React");
    expect(learnings).toContain("zawsze sprawdzaj build przed mergem");
    expect(learnings).not.toContain("Zawsze używaj pnpm zamiast npm");
  });

  it("builds complete persistent bot identity, memory, routine, and teammate context", () => {
    const bot: Pick<Bot, "id" | "name" | "prompt" | "triggers" | "paused" | "projectPath" | "permissions"> = {
      id: "bot-1",
      name: "Szef Sztabu",
      prompt: "Pilnujesz porannych priorytetów i CRM.",
      triggers: [{ kind: "schedule", cron: "30 8 * * 1-5" }],
      paused: false,
      projectPath: "",
      permissions: { mode: "ask", allowedTools: [] },
    };
    const ctx = buildBotSystemContext({
      bot,
      memory: "- Klient VIP: Acme Corp\n",
      workspaceDir: "/tmp/desk/automations/bot-1/workspace",
      teammates: [
        { id: "bot-1", name: "Szef Sztabu", prompt: "Pilnujesz priorytetów" },
        { id: "bot-2", name: "Badacz", prompt: "Monitoruje konkurencję w sieci" },
      ],
    });
    expect(ctx).toContain("Szef Sztabu");
    expect(ctx).toContain("Pilnujesz porannych priorytetów i CRM.");
    expect(ctx).toContain("Klient VIP: Acme Corp");
    expect(ctx).toContain("/tmp/desk/automations/bot-1/workspace");
    expect(ctx).toContain("Dni robocze 8:30");
    expect(ctx).toContain("@Badacz");
    expect(ctx).not.toContain("- @Szef Sztabu");
    expect(ctx).toContain("call_owner");
  });
});
