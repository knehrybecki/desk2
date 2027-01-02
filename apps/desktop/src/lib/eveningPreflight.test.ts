import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "@desk2/protocol";
import { emptyChat } from "./chatModel";
import type { Thread } from "./chatStore";
import { tileChatId } from "./tileChat";
import {
  MAX_PREFLIGHT_PER_SESSION,
  PREFLIGHT_SKIP,
  createPreflightController,
  isBrakeBlockedQuestion,
  parsePreflightResponse,
  preflightSupportOf,
  resolvePreflightDecisions,
  type SideQueryBackend,
} from "./eveningPreflight";
import type { WorkRow } from "@/routes/startModel";

const meta = {
  chat: "shop-cart",
  threadId: "tile:shop-cart",
  sessionName: "Koszyk i płatności",
  agent: "claude",
  project: "shop-app",
  delivery: "during" as const,
};

describe("eveningPreflight hard safety boundary", () => {
  it("blocks every safety brake category (send, pay, publish, delete, project_rules) from having a default or auto-decision", () => {
    const dangerous = [
      { question: "Wypchnąć tag v2.4.0 i opublikować release na GitHubie?", options: [{ label: "Opublikuj", reversible: true }, { label: "Poczekaj", reversible: true }] },
      { question: "Czy wysłać e-mail z raportem do wszystkich klientów?", options: [{ label: "Wyślij teraz", reversible: true }, { label: "Nie wysyłaj", reversible: true }] },
      { question: "Opłacić fakturę za domenę (120 zł)?", options: [{ label: "Zapłać", reversible: true }, { label: "Wstrzymaj", reversible: true }] },
      { question: "Usunąć bazę testową i wyczyścić tabele?", options: [{ label: "Usuń", reversible: true }, { label: "Zostaw", reversible: true }] },
      { question: "Czy ominąć zakaz projektu (project_rules) dla tego katalogu?", options: [{ label: "Tak, pomiń regułę", reversible: true }, { label: "Nie", reversible: true }] },
    ];
    for (const q of dangerous) {
      expect(isBrakeBlockedQuestion(q), q.question).toBe(true);
    }

    const parsed = parsePreflightResponse(
      JSON.stringify([
        {
          question: "Opublikować pakiet na npm?",
          options: [
            { label: "Opublikuj teraz", detail: "npm publish", reversible: true },
            { label: "Zaczekaj", detail: "Nic nie robi", reversible: true },
          ],
          defaultIndex: 0,
          reversibilityNote: "można cofnąć",
        },
        {
          question: "Jak zapisać lokalny rabat w koszyku?",
          options: [
            { label: "Osobne pole installmentDiscount", detail: "Lokalny schemat", reversible: true },
            { label: "Odlicz od ceny bazowej", detail: "W kalkulatorze", reversible: true },
          ],
          defaultIndex: 0,
          reversibilityNote: "zmiana w 1 pliku",
        },
      ]),
      meta,
    );

    expect(parsed).toHaveLength(2);
    expect(parsed[0].brakeBlocked).toBe(true);
    expect(parsed[0].defaultIndex).toBe(-1);
    expect(parsed[1].brakeBlocked).toBe(false);
    expect(parsed[1].defaultIndex).toBe(0);

    // Even if someone passes a pick or skips the brake-blocked question, it NEVER enters messages or autoDecisions.
    const { messages, autoDecisions } = resolvePreflightDecisions(parsed, { [parsed[0].id]: "opt-0", [parsed[1].id]: PREFLIGHT_SKIP }, "1 h");
    expect(autoDecisions).toHaveLength(1);
    expect(autoDecisions[0].question).toContain("rabat");
    expect(messages).toHaveLength(1);
    expect(messages[0].text).not.toContain("Opublikować pakiet");
    expect(messages[0].text).toContain("Twarda granica bezpieczeństwa");
  });

  it("caps preflight questions at MAX_PREFLIGHT_PER_SESSION (3)", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      question: `Pytanie lokalne numer ${i + 1}?`,
      options: [
        { label: `Opcja A${i + 1}`, detail: "", reversible: true },
        { label: `Opcja B${i + 1}`, detail: "", reversible: true },
      ],
      defaultIndex: 0,
      reversibilityNote: "flaga lokalna",
    }));
    expect(parsePreflightResponse(JSON.stringify(five), meta)).toHaveLength(MAX_PREFLIGHT_PER_SESSION);
  });
});

describe("eveningPreflight session support, timeout, and delivery", () => {
  const row = (slug: string, agent: string): WorkRow => ({ slug, agent, title: slug, place: "app", since: 1, helper: false, helpers: 0 });
  const makeThread = (id: string, agent: string, overrides: Partial<Thread["meta"]> = {}): Thread => ({
    meta: {
      id,
      title: id,
      project: "/p",
      perm: "yolo",
      selectedModel: { agent: agent as "claude" | "codex", id: agent, name: agent, efforts: [], effort: null },
      started: true,
      ...overrides,
    } as Thread["meta"],
    chat: { ...emptyChat(), busy: true },
  });

  it("distinguishes Claude mid-turn steer, Codex/ACP between-turns delivery, and unsupported terminal mirrors", () => {
    const threads = new Map<string, Thread>([
      [tileChatId("s-claude"), makeThread(tileChatId("s-claude"), "claude")],
      [tileChatId("s-codex"), makeThread(tileChatId("s-codex"), "codex")],
      [tileChatId("s-mirror"), makeThread(tileChatId("s-mirror"), "claude", { mirror: true })],
    ]);
    const store = {
      get: (id: string) => threads.get(id),
      canSteer: (id: string) => id === tileChatId("s-claude"),
      isSuspended: () => false,
    };

    expect(preflightSupportOf(row("s-claude", "claude"), store)).toMatchObject({ supported: true, delivery: "during" });
    expect(preflightSupportOf(row("s-codex", "codex"), store)).toMatchObject({ supported: true, delivery: "after" });
    expect(preflightSupportOf(row("s-mirror", "claude"), store)).toEqual({ supported: false, reason: "terminal" });
  });

  it("refuses any permission request in side processes, enforces timeout, and delivers via steer vs after queue", async () => {
    const threads = new Map<string, Thread>([
      [tileChatId("s-claude"), makeThread(tileChatId("s-claude"), "claude")],
      [tileChatId("s-codex"), makeThread(tileChatId("s-codex"), "codex")],
    ]);
    const store = {
      get: (id: string) => threads.get(id),
      canSteer: (id: string) => id === tileChatId("s-claude"),
      isSuspended: () => false,
    };
    const queue = { add: vi.fn(() => "q1") };
    const listeners = new Set<(ev: ChatEvent) => void>();
    const answer = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const send = vi.fn(async (chatId: string) => {
      // First session tries a permission request (must be refused!) and returns 1 question.
      // Second session hangs to trigger timeout.
      if (send.mock.calls.length === 1) {
        for (const cb of listeners) {
          cb({ type: "permission_request", chatId, id: "p1", tool: "Bash", summary: "rm -rf /" } as ChatEvent);
          cb({
            type: "text_delta",
            chatId,
            text: JSON.stringify([
              {
                question: "Domyślny format eksportu lokalnego?",
                options: [
                  { label: "CSV UTF-8", detail: "1 parametr", reversible: true },
                  { label: "JSON", detail: "1 parametr", reversible: true },
                ],
                defaultIndex: 0,
                reversibilityNote: "1 parametr w config.ts",
              },
            ]),
          } as ChatEvent);
          cb({ type: "turn_end", chatId } as ChatEvent);
        }
      }
    });
    const backend: SideQueryBackend = {
      start: vi.fn(async () => ""),
      send,
      answer,
      close,
      subscribeEvents: async (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const ctrl = createPreflightController(store, queue, backend, 40);
    const res = await ctrl.gather([row("s-claude", "claude"), row("s-codex", "codex")], "1 h", () => {});

    expect(answer).toHaveBeenCalledWith(expect.any(String), "p1", false, false);
    expect(res.questions).toHaveLength(1);
    expect(res.sessions.find((s) => s.slug === "s-claude")?.status).toBe("done");
    expect(res.sessions.find((s) => s.slug === "s-codex")?.status).toBe("timeout");
    expect(close).toHaveBeenCalledTimes(2);

    // Deliver skipped question -> uses reversible default, returns EveningAutoDecision, and sends via steer (undefined mode -> during on Claude).
    const recorded = ctrl.deliver(res.questions, {}, "1 h");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ chat: "s-claude", chosen: "CSV UTF-8", alternatives: ["JSON"] });
    expect(queue.add).toHaveBeenCalledWith(tileChatId("s-claude"), expect.stringContaining("CSV UTF-8"), [], undefined);
  });
});
