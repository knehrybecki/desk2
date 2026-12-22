import { isTauriRuntime } from "./runtime";
import type { ChatEvent } from "@desk2/protocol";
import { chatReducer, emptyChat, type ChatState } from "./chatModel";
import type { ChatStore, ThreadMeta } from "./chatStore";

/** Browser-only demo threads (what the mockup shows), built by replaying real event shapes through the reducer. */
const play = (chatId: string, user: string, events: Record<string, unknown>[], start: number, state: ChatState = emptyChat()): ChatState => {
  let s = chatReducer(state, { type: "user_send", id: `${chatId}-u${start}`, text: user, attachments: [], at: start });
  events.forEach((e, i) => {
    s = chatReducer(s, { type: "event", event: { chatId, ...e } as ChatEvent, at: start + 2_000 + i * 20_000 });
  });
  return s;
};

const meta = (id: string, title: string, projectName: string, projectPath: string | null, at: number): ThreadMeta => ({
  id, title, modelIdx: 0, effort: 2, perm: "yolo", cwd: projectPath ?? "/tmp/desk-chat", projectPath, projectName, started: true, createdAt: at, tile: null, mirror: false,
});

export function seedFixtureThreads(store: ChatStore) {
  if (isTauriRuntime()) return;
  const at = Date.now() - 4 * 60_000;
  const edit = JSON.stringify({ file_path: "src/webhooks/queue.ts", old_string: "await queue.add('order', event);", new_string: "await queue.add('order', event, {\n  jobId: event.id,\n});" });
  const crm = play(
    "crm-427",
    "Webhooki czasem zapisują to samo zamówienie dwa razy. Sprawdź kolejkę i zaproponuj poprawkę.",
    [
      { type: "turn_start" },
      { type: "tool_call", id: "r1", name: "Read", input: '{"file_path":"src/webhooks/queue.ts"}' },
      { type: "tool_result", id: "r1", ok: true, output: "" },
      { type: "tool_call", id: "r2", name: "Read", input: '{"file_path":"tests/queue.test.ts"}' },
      { type: "tool_result", id: "r2", ok: true, output: "" },
      { type: "tool_call", id: "r3", name: "Read", input: '{"file_path":"docs/plan.md"}' },
      { type: "tool_result", id: "r3", ok: true, output: "" },
      { type: "tool_call", id: "s1", name: "Skill", input: '{"skill":"crm-db-rules"}' },
      { type: "tool_result", id: "s1", ok: true, output: "" },
      { type: "tool_call", id: "m1", name: "mcp__acme-crm__get_task", input: "{}" },
      { type: "tool_result", id: "m1", ok: true, output: "" },
      { type: "tool_call", id: "e1", name: "Edit", input: edit },
      { type: "tool_result", id: "e1", ok: true, output: "" },
      { type: "text_delta", text: "Po ponownej dostawie kolejka tworzyła nowe zadanie. Ustawiłem identyfikator zdarzenia jako klucz, więc druga dostawa trafi do tego samego zadania." },
      { type: "tool_call", id: "t1", name: "Task", input: '{"description":"Testy kolejki"}' },
      { type: "subagent_start", parentToolId: "t1", agent: "Codex · testy" },
      { type: "tool_call", id: "g1", name: "Grep", input: '{"pattern":"queue.add"}', parent: "t1" },
      { type: "permission_request", id: "perm1", tool: "Bash", summary: '{"command":"pnpm test queue"}' },
      { type: "usage", inputTokens: 52_000, outputTokens: 1_100, contextUsed: 52_000, contextLimit: 200_000 },
    ],
    at,
  );
  const filters = play(
    "crm-419",
    "Jak zapamiętać ostatnie filtry każdego handlowca?",
    [
      { type: "turn_start" },
      { type: "text_delta", text: "Zapiszmy filtry w preferencjach konta. Przy wejściu z linku pierwszeństwo powinny mieć parametry z adresu." },
      { type: "usage", inputTokens: 18_000, outputTokens: 300, contextUsed: 18_000, contextLimit: 200_000 },
      { type: "turn_end", sessionId: "fixture-419", interrupted: false },
    ],
    at - 85 * 60_000,
  );
  store.seed(meta("crm-427", "Kolejka webhooków", "acme-crm", "/Users/adam/Documents/projects/acme-crm", at), { ...crm, sessionId: "crm-427" });
  store.seed(meta("crm-419", "Filtry zamówień", "acme-crm", "/Users/adam/Documents/projects/acme-crm", at - 85 * 60_000), { ...filters, sessionId: "crm-419" });
  const tileAt = at - 6 * 60_000;
  const tile = play(
    "tile:acme-crm-claude-1",
    "Sprawdź, czy kolejka po piątej próbie odkłada webhook do osobnej tabeli.",
    [
      { type: "turn_start" },
      { type: "tool_call", id: "a1", name: "Read", input: '{"file_path":"src/webhooks/queue.ts"}' },
      { type: "tool_result", id: "a1", ok: true, output: "" },
      { type: "tool_call", id: "a2", name: "Edit", input: edit },
      { type: "tool_result", id: "a2", ok: true, output: "" },
      { type: "text_delta", text: "Po piątej próbie webhook trafia do tabeli webhook_dead_letter. Dodałem test i migrację, czekam na zgodę na uruchomienie jej na stagingu." },
      { type: "tool_call", id: "w1", name: "Task", input: '{"description":"Testy kolejki"}' },
      { type: "subagent_start", parentToolId: "w1", agent: "Codex · testy" },
      { type: "tool_call", id: "w2", name: "Bash", input: '{"command":"pnpm test queue"}', parent: "w1" },
      { type: "tool_result", id: "w2", ok: true, output: "3 passed" },
      { type: "subagent_end", parentToolId: "w1", agent: "Codex · testy" },
      { type: "permission_request", id: "perm-tile", tool: "Bash", summary: '{"command":"pnpm migrate:staging"}' },
      { type: "usage", inputTokens: 31_000, outputTokens: 700, contextUsed: 31_000, contextLimit: 200_000 },
    ],
    tileAt,
  );
  store.seed({ ...meta("tile:acme-crm-claude-1", "Kolejka webhooków", "acme-crm", "/Users/adam/Documents/projects/acme-crm", tileAt), tile: "acme-crm-claude-1" }, tile);
}
