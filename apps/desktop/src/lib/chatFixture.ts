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

/** Plays one scripted turn; with permission "ask" it stops on a permission request until it is answered. */
export function fixtureSend(chatId: string, text: string, ask: boolean) {
  assertBrowserPreview();
  fixtureStop(chatId);
  if (/^\/compact\b/.test(text)) return fixtureCompact(chatId);
  const reply =
    /test/i.test(text)
      ? "Dodam test w tests/queue.test.ts. Wyślę równolegle dwa webhooki z tym samym event.id i sprawdzę, czy kolejka zawiera jedno zadanie."
      : "Kluczem zadania powinien być identyfikator zdarzenia. Warto też zachować zakończone zadania przez cały okres ponowień, żeby spóźniona kopia nie utworzyła nowego wpisu.";
  const steps: (() => void)[] = [
    () => emit(chatId, { type: "turn_start" }),
    () => emit(chatId, { type: "thinking_delta", text: "Sprawdzam kolejkę." }),
    () => emit(chatId, { type: "tool_call", id: `${chatId}-r`, name: "Read", input: '{"file_path":"src/webhooks/queue.ts"}' }),
    () => emit(chatId, { type: "tool_result", id: `${chatId}-r`, ok: true, output: "export async function enqueue(event) { ... }" }),
    () => emit(chatId, { type: "tool_call", id: `${chatId}-t`, name: "Task", input: '{"description":"Testy kolejki","subagent_type":"Codex"}' }),
    () => emit(chatId, { type: "subagent_start", parentToolId: `${chatId}-t`, agent: "Codex · testy" }),
    () => emit(chatId, { type: "tool_call", id: `${chatId}-g`, name: "Grep", input: '{"pattern":"queue.add"}', parent: `${chatId}-t` }),
    () => emit(chatId, { type: "tool_result", id: `${chatId}-g`, ok: true, output: "src/webhooks/queue.ts:14" }),
    () => emit(chatId, { type: "tool_result", id: `${chatId}-t`, ok: true, output: "3 testy" }),
    () => emit(chatId, { type: "subagent_end", parentToolId: `${chatId}-t`, agent: "Codex · testy" }),
  ];
  const edit = () => {
    emit(chatId, { type: "tool_call", id: `${chatId}-e`, name: "Edit", input: JSON.stringify({ file_path: "src/webhooks/queue.ts", old_string: "await queue.add('order', event);", new_string: "await queue.add('order', event, {\n  jobId: event.id,\n});" }) });
    emit(chatId, { type: "tool_result", id: `${chatId}-e`, ok: true, output: "ok" });
  };
  const words = reply.split(" ");
  const run = (i: number) => {
    const list = timers.get(chatId) ?? [];
    timers.set(chatId, list);
    if (i >= steps.length) {
      edit();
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
        steps[i]();
        if (ask && i === 2) {
          emit(chatId, { type: "permission_request", id: `${chatId}-p`, tool: "Read", summary: '{"file_path":"src/webhooks/queue.ts"}', alwaysRule: "Read(src/webhooks/queue.ts)" });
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
