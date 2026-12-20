import { assertBrowserPreview } from "./runtime";
import type { ChatEvent } from "@desk2/protocol";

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
    () => emit(chatId, { type: "tool_call", id: `${chatId}-g`, name: "Grep", input: '{"pattern":"queue.add"}' }),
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
