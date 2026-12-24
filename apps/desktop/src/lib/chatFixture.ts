import { demoWork } from "./chatDemo";
import { assertBrowserPreview } from "./runtime";
import type { ChatEvent, ContextReport, SlashCommand } from "@desk2/protocol";

/** Browser stand-in for the chat backend: the same `chat://event` payloads, scripted, so the screen runs without Tauri. */
type Listener = (e: ChatEvent) => void;
const listeners = new Set<Listener>();
const timers = new Map<string, number[]>();
const waiting = new Map<string, () => void>();

export const fixtureListen = (cb: Listener) => {
  assertBrowserPreview();
  const own: Listener = (e) => cb(e); // a Set would merge two subscriptions of the same callback (React StrictMode)
  listeners.add(own);
  return () => void listeners.delete(own);
};

const emit = (chatId: string, e: Record<string, unknown>) => listeners.forEach((l) => l({ chatId, ...e } as ChatEvent));

const demoQuestions = [
  { question: "Gdzie trzymać kolejkę webhooków?", header: "Kolejka", multiSelect: false, options: [
    { label: "Redis (polecane)", description: "Jest już na serwerze i ma gotowe ponowienia." },
    { label: "Postgres", description: "Bez nowej usługi, ale ponowienia piszemy sami." },
  ] },
  { question: "Które zdarzenia mają przechodzić przez kolejkę?", header: "Zakres", multiSelect: true, options: [
    { label: "Płatności", description: "Najczęściej przychodzą dwa razy." },
    { label: "Zwroty" },
    { label: "Zmiany stanów magazynu", description: "Dużo zdarzeń, do kilku tysięcy na godzinę." },
  ] },
  { question: "Jak długo pamiętać zakończone zadania?", header: "Czas", multiSelect: false, options: [{ label: "24 godziny" }, { label: "7 dni" }] },
  { question: "Czy coś jeszcze mam wziąć pod uwagę?", header: "", multiSelect: false, options: [] },
  { question: "Czy mam potem opublikować tę zmianę na serwerze testowym?", header: "Zgoda", multiSelect: false, options: [
    { label: "Opublikuj", description: "Zmiana od razu trafi na serwer, z którego korzystają testerzy." },
    { label: "Nie teraz" },
  ] },
];

/** Plays one scripted turn; with permission "ask" it stops on a permission request until it is answered. */
export function fixtureSend(chatId: string, text: string, ask: boolean) {
  assertBrowserPreview();
  fixtureStop(chatId);
  if (/^\/compact\b/.test(text)) return fixtureCompact(chatId);
  const reply =
    /test/i.test(text)
      ? "Dodam test w tests/queue.test.ts. Wyślę równolegle dwa webhooki z tym samym event.id i sprawdzę, czy kolejka zawiera jedno zadanie."
      : "Kluczem zadania powinien być identyfikator zdarzenia. Warto też zachować zakończone zadania przez cały okres ponowień, żeby spóźniona kopia nie utworzyła nowego wpisu.";
  const turn = `${chatId}-${Date.now().toString(36)}`;
  const task = `${turn}-t`;
  if (/pytania/i.test(text)) {
    emit(chatId, { type: "turn_start" });
    emit(chatId, { type: "text_delta", text: "Zanim zacznę, potrzebuję kilku decyzji." });
    timers.set(chatId, [window.setTimeout(() => emit(chatId, { type: "permission_request", id: `${turn}-q`, tool: "AskUserQuestion", summary: JSON.stringify({ questions: demoQuestions }) }), 900)]);
    waiting.set(chatId, () => {
      emit(chatId, { type: "text_delta", text: " Dziękuję, zaczynam." });
      emit(chatId, { type: "turn_end", sessionId: `fixture-${chatId}`, interrupted: false });
    });
    return;
  }
  const steps: Record<string, unknown>[] = [
    { type: "turn_start" },
    ...demoWork(turn),
    { type: "tool_call", id: task, name: "Task", input: '{"description":"Testy kolejki","subagent_type":"Codex"}' },
    { type: "subagent_start", parentToolId: task, agent: "Codex · testy" },
    { type: "tool_call", id: `${turn}-g`, name: "Grep", input: '{"pattern":"queue.add"}', parent: task },
    { type: "tool_result", id: `${turn}-g`, ok: true, output: "src/webhooks/queue.ts:14" },
    { type: "tool_result", id: task, ok: true, output: "3 testy" },
    { type: "subagent_end", parentToolId: task, agent: "Codex · testy" },
    { type: "peer_message", from: "Kolejka webhooków", address: "uds:/tmp/demo.sock", text: "Zmieniam `queue.ts`. Czy Twoje testy już przechodzą?" },
    { type: "tool_call", id: `${turn}-m`, name: "SendMessage", input: '{"to":"uds:/tmp/demo.sock","summary":"Testy","message":"Tak, wszystkie **3 testy** przechodzą. Możesz scalać."}' },
    { type: "tool_result", id: `${turn}-m`, ok: true, output: '{"success":true}' },
  ];
  /** The first step that asks: the change of a file. */
  const asks = steps.findIndex((step) => step.type === "tool_call" && step.name === "Edit");
  const words = reply.split(" ");
  const run = (i: number) => {
    const list = timers.get(chatId) ?? [];
    timers.set(chatId, list);
    if (i >= steps.length) {
      words.forEach((w, k) => list.push(window.setTimeout(() => emit(chatId, { type: "text_delta", text: (k ? " " : "") + w }), 40 * (k + 1))));
      list.push(
        window.setTimeout(() => {
          emit(chatId, { type: "usage", inputTokens: 42_000, outputTokens: 800, contextUsed: 42_800, contextLimit: 200_000 });
          emit(chatId, { type: "turn_end", sessionId: `fixture-${chatId}`, interrupted: false });
        }, 40 * (words.length + 2)),
      );
      return;
    }
    list.push(
      window.setTimeout(() => {
        emit(chatId, steps[i]);
        if (ask && i === asks) {
          emit(chatId, { type: "permission_request", id: `${turn}-p`, tool: "Edit", summary: '{"file_path":"src/webhooks/queue.ts"}', alwaysRule: "Edit(src/webhooks/queue.ts)" });
          waiting.set(chatId, () => run(i + 1));
          return;
        }
        run(i + 1);
      }, 120),
    );
  };
  run(0);
}

function fixtureCompact(chatId: string) {
  emit(chatId, { type: "turn_start" });
  emit(chatId, { type: "compaction", state: "running" });
  timers.set(chatId, [
    window.setTimeout(() => {
      emit(chatId, { type: "compaction", state: "done", before: 42_800, after: 9_600 });
      emit(chatId, { type: "turn_end", sessionId: `fixture-${chatId}`, interrupted: false });
    }, 1_500),
  ]);
}

/** What the Claude CLI lists; the skills are made up. */
export function fixtureCommands(): SlashCommand[] {
  assertBrowserPreview();
  const own = (name: string, text: string, hint = "", aliases: string[] = []): SlashCommand => ({ name, aliases, text, hint, builtin: true });
  const skill = (name: string, text: string): SlashCommand => ({ name, aliases: [], text, hint: "", builtin: false });
  return [
    own("compact", "Free up context by summarizing the conversation so far", "<optional custom summarization instructions>"),
    own("context", "Show current context usage"),
    own("code-review", "Review the current diff or a PR for bugs", "[low|medium|high|xhigh|max|ultra] [--fix]", ["review"]),
    own("init", "Initialize a new CLAUDE.md file with codebase documentation"),
    own("mcp", "Manage MCP servers", "[reconnect|enable|disable [<server>|all]]"),
    own("recap", "Generate a one-line session recap now"),
    own("reload-skills", "Pick up skills added or changed on disk during this session"),
    own("security-review", "Complete a security review of the pending changes on the current branch"),
    own("usage", "Show session cost, plan usage, and what's contributing to your limits", "", ["cost", "stats"]),
    skill("order-rules", "Zasady zmian w zamówieniach"),
    skill("release-notes", "Opis wydania z listy zmian"),
  ];
}

export function fixtureContext(): ContextReport {
  assertBrowserPreview();
  const part = (id: string, name: string, tokens: number, kind: ContextReport["parts"][number]["kind"] = "used") => ({ id, name, tokens, kind });
  return {
    used: 42_800, limit: 200_000, live: true,
    parts: [
      part("system_prompt", "System prompt", 6_300),
      part("system_tools", "System tools", 11_900),
      part("mcp_instructions", "MCP server instructions", 2_100),
      part("custom_agents", "Custom agents", 400),
      part("memory_files", "Memory files", 1_200),
      part("skills", "Skills", 4_700),
      part("messages", "Messages", 16_200),
      part("autocompact_buffer", "Autocompact buffer", 33_000, "buffer"),
      part("free_space", "Free space", 124_200, "free"),
      part("mcp_tools_deferred", "MCP tools", 48_500, "deferred"),
      part("system_tools_deferred", "System tools", 21_300, "deferred"),
    ],
  };
}

export function fixtureStop(chatId: string) {
  assertBrowserPreview();
  (timers.get(chatId) ?? []).forEach((t) => window.clearTimeout(t));
  timers.delete(chatId);
  waiting.delete(chatId);
}

export function fixtureInterrupt(chatId: string) {
  assertBrowserPreview();
  fixtureStop(chatId);
  emit(chatId, { type: "turn_end", sessionId: null, interrupted: true });
}

export function fixtureAnswer(chatId: string, allow: boolean) {
  assertBrowserPreview();
  const next = waiting.get(chatId);
  waiting.delete(chatId);
  if (!next) return;
  if (allow) next();
  else emit(chatId, { type: "turn_end", sessionId: null, interrupted: true });
}
