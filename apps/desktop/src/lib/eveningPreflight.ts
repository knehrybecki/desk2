import { listen } from "@tauri-apps/api/event";
import { goesOut, isConsent, type ChatEvent, type EveningAutoDecision, type EveningAwayMode } from "@desk2/protocol";
import { chatReducer, describeTool, emptyChat, type ChatState, type Turn } from "./chatModel";
import { startArgs, type ChatBackend, type ChatStore, type Thread } from "./chatStore";
import type { MessageQueue } from "./messageQueue";
import { isTauriRuntime } from "./runtime";
import { isAcp, threadModel, tileChatId } from "./tileChat";
import type { WorkRow } from "@/routes/startModel";

/** Hard limit on preflight questions per session so the owner is never flooded. */
export const MAX_PREFLIGHT_PER_SESSION = 3;
/** Short per-session timeout so leaving is never delayed. */
export const PREFLIGHT_TIMEOUT_MS = 15_000;
/** Max read-only side processes running concurrently during preflight gathering. */
export const MAX_PREFLIGHT_CONCURRENCY = 4;
const CONTEXT_LIMIT = 48_000;

export type PreflightDelivery = "during" | "after";
export type PreflightSessionStatus = "pending" | "asking" | "done" | "timeout" | "unsupported" | "error";

export interface PreflightOption {
  id: string;
  label: string;
  detail: string;
  reversible: boolean;
}

export interface PreflightQuestion {
  id: string;
  chat: string;
  threadId: string;
  sessionName: string;
  agent: string;
  project: string;
  delivery: PreflightDelivery;
  question: string;
  options: PreflightOption[];
  /** Index of the safe reversible default option, or -1 when brake-blocked. */
  defaultIndex: number;
  reversibilityNote: string;
  /** True when the question touches a safety brake category (Send/Pay/Publish/Delete/project_rules). Never auto-approved or given a default. */
  brakeBlocked: boolean;
}

export interface PreflightSessionState {
  slug: string;
  threadId: string | null;
  title: string;
  place: string;
  agent: string;
  delivery: PreflightDelivery | null;
  status: PreflightSessionStatus;
  count: number;
  reason?: "terminal" | "pending" | "compaction" | "unsupported" | "timeout" | "error";
}

export interface PreflightProgress {
  sessions: PreflightSessionState[];
  questions: PreflightQuestion[];
  done: boolean;
}

export interface PreflightController {
  /** Queries working sessions with read-only side processes without interrupting running turns. */
  gather: (
    work: readonly WorkRow[],
    awayLabel: string,
    onProgress: (p: PreflightProgress) => void,
    signal?: AbortSignal,
  ) => Promise<PreflightProgress>;
  /** Sends owner answers and reversible-default instructions to sessions; returns auto-decisions for the return report. */
  deliver: (
    questions: readonly PreflightQuestion[],
    picks: Readonly<Record<string, string>>,
    awayLabel: string,
  ) => EveningAutoDecision[];
}

/**
 * Extra patterns for project_rules and explicit brake bypasses on top of `@desk2/protocol`'s `isConsent` / `goesOut`.
 * Any match forces `brakeBlocked = true` so the question can NEVER be pre-approved or given a default.
 */
const BRAKE_RULE_PATTERNS = [
  /\bproject[_ -]?rules?\b/i,
  /\bzakaz(?:y|ów|u|em)? projektu\b/i,
  /\breguł[ay] projektu\b/i,
  /\bomiń hamulec\b/i,
  /\bwyłącz hamulec\b/i,
  /\bbypass (?:the )?(?:safety )?brake\b/i,
  /\brm\s+-rf\b/i,
  /\bdrop\s+table\b/i,
  /\bgit\s+push\s+--force\b/i,
];

/** Hard safety boundary: returns true if a preflight question touches any safety brake action or project_rules. */
export function isBrakeBlockedQuestion(q: { question: string; options: readonly { label: string; detail?: string }[]; reversibilityNote?: string }): boolean {
  const labels = q.options.map((o) => o.label);
  const details = q.options.map((o) => o.detail ?? "");
  if (isConsent({ question: q.question, header: "", options: labels, details })) return true;
  const allText = [q.question, ...labels, ...details, q.reversibilityNote ?? ""].join("\n");
  if (goesOut(allText)) return true;
  return BRAKE_RULE_PATTERNS.some((re) => re.test(allText));
}

function turnText(t: Turn): string {
  if (t.role === "user") return `User: ${t.text}`;
  if (t.role === "shell") return `Owner shell: ${t.command}`;
  return (
    "Assistant: " +
    t.blocks
      .map((b) =>
        b.kind === "text"
          ? b.text
          : b.kind === "tool"
            ? `[${b.name} ${describeTool(b.name, b.input).target} - ${b.status}]`
            : "",
      )
      .filter(Boolean)
      .join("\n")
  );
}

/** Prompt for the read-only side copy of a working agent. */
export function preflightPrompt(turns: readonly Turn[], awayLabel: string): string {
  const kept: string[] = [];
  let size = 0;
  for (const text of turns.map(turnText).reverse()) {
    size += text.length;
    if (size > CONTEXT_LIMIT && kept.length) break;
    kept.unshift(text.slice(-CONTEXT_LIMIT));
  }
  return [
    `The owner is stepping away (${awayLabel}). Another copy of you is actively working on the conversation below — do NOT run tools, edit files, or execute commands.`,
    `List at most ${MAX_PREFLIGHT_PER_SESSION} concrete, high-impact design or product decisions that the working session might get stuck on before finishing its task.`,
    "For each decision provide 2–3 short options and pick ONE safe, strictly REVERSIBLE local default (e.g., local code/config/flag) that can be used if the owner skips the question.",
    "NEVER ask about sending messages externally, paying, publishing, deleting data, force-pushing, merging, or overriding project_rules — the safety brake will always pause for those separately.",
    "If no decisions are needed, return an empty JSON array: []",
    'Respond ONLY with valid JSON matching: [{"question":"...","options":[{"label":"...","detail":"...","reversible":true}],"defaultIndex":0,"reversibilityNote":"..."}]',
    "Conversation so far:\n" + kept.join("\n\n"),
  ].join("\n\n");
}

function extractJsonArray(raw: string): unknown[] {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim() ?? trimmed;
  const candidates = [fenced];
  const firstBracket = fenced.indexOf("[");
  const lastBracket = fenced.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(fenced.slice(firstBracket, lastBracket + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === "object" && Array.isArray((parsed as { questions?: unknown }).questions)) {
        return (parsed as { questions: unknown[] }).questions;
      }
    } catch {
      // Try next candidate
    }
  }
  return [];
}

/** Parses and sanitizes the read-only side agent response, enforcing the max-3 limit and hard safety brake filter. */
export function parsePreflightResponse(
  raw: string,
  meta: { chat: string; threadId: string; sessionName: string; agent: string; project: string; delivery: PreflightDelivery },
): PreflightQuestion[] {
  const list = extractJsonArray(raw);
  const out: PreflightQuestion[] = [];
  for (let i = 0; i < list.length && out.length < MAX_PREFLIGHT_PER_SESSION; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const question = typeof obj.question === "string" ? obj.question.trim() : "";
    if (!question || !Array.isArray(obj.options)) continue;
    const options: PreflightOption[] = [];
    for (let j = 0; j < obj.options.length && options.length < 4; j++) {
      const opt = obj.options[j];
      if (typeof opt === "string" && opt.trim()) {
        options.push({ id: `opt-${j}`, label: opt.trim(), detail: "", reversible: j === 0 });
      } else if (opt && typeof opt === "object") {
        const o = opt as Record<string, unknown>;
        const label = typeof o.label === "string" ? o.label.trim() : "";
        if (!label) continue;
        options.push({
          id: `opt-${j}`,
          label,
          detail: typeof o.detail === "string" ? o.detail.trim() : "",
          reversible: o.reversible === true,
        });
      }
    }
    if (options.length < 2) continue;
    const reversibilityNote = typeof obj.reversibilityNote === "string" ? obj.reversibilityNote.trim() : "";
    const brakeBlocked = isBrakeBlockedQuestion({ question, options, reversibilityNote });
    let defaultIndex = -1;
    if (!brakeBlocked) {
      const rawIdx = typeof obj.defaultIndex === "number" && Number.isInteger(obj.defaultIndex) ? obj.defaultIndex : 0;
      if (rawIdx >= 0 && rawIdx < options.length && options[rawIdx].reversible) {
        defaultIndex = rawIdx;
      } else {
        defaultIndex = options.findIndex((o) => o.reversible);
        if (defaultIndex < 0) {
          // If the agent omitted reversible flags on an ordinary local question, mark the first safe option reversible.
          options[0] = { ...options[0], reversible: true };
          defaultIndex = 0;
        }
      }
    }
    out.push({
      id: `pre:${meta.chat}:${out.length + 1}`,
      chat: meta.chat,
      threadId: meta.threadId,
      sessionName: meta.sessionName,
      agent: meta.agent,
      project: meta.project,
      delivery: meta.delivery,
      question,
      options,
      defaultIndex,
      reversibilityNote: brakeBlocked ? "" : reversibilityNote,
      brakeBlocked,
    });
  }
  return out;
}

/** Checks whether a working session supports non-interrupting preflight questioning and how answers will be delivered. */
export function preflightSupportOf(
  row: WorkRow,
  store: Pick<ChatStore, "get" | "canSteer" | "isSuspended">,
): { supported: true; threadId: string; thread: Thread; delivery: PreflightDelivery } | { supported: false; reason: "terminal" | "pending" | "compaction" | "unsupported" } {
  const candidates = [tileChatId(row.slug), row.slug];
  let thread: Thread | undefined;
  let threadId = "";
  for (const id of candidates) {
    const found = store.get(id);
    if (found) {
      thread = found;
      threadId = id;
      break;
    }
  }
  if (!thread) return { supported: false, reason: "unsupported" };
  if (thread.meta.mirror) return { supported: false, reason: "terminal" };
  if (thread.chat.pending) return { supported: false, reason: "pending" };
  if (store.isSuspended(threadId)) return { supported: false, reason: "unsupported" };
  const last = thread.chat.turns.at(-1);
  const lastBlock = last?.role === "agent" ? last.blocks.at(-1) : undefined;
  if (lastBlock?.kind === "compaction" && lastBlock.state === "running") {
    return { supported: false, reason: "compaction" };
  }
  return {
    supported: true,
    threadId,
    thread,
    delivery: store.canSteer(threadId) ? "during" : "after",
  };
}

/** Builds the single concise decision briefing sent to a working session before the owner leaves. */
export function buildDecisionsMessage(
  awayLabel: string,
  answered: readonly { question: string; chosen: string }[],
  defaults: readonly { question: string; chosen: string; reversibilityNote: string }[],
): string {
  const lines: string[] = [
    `[Desk · decyzje przed wyjściem (${awayLabel})]`,
    "Właściciel odchodzi od komputera. Poniżej znajdują się jego odpowiedzi na przewidywane pytania:",
  ];
  for (const a of answered) {
    lines.push(`- Pytanie: „${a.question}” → Wybór właściciela: ${a.chosen}`);
  }
  for (const d of defaults) {
    const rev = d.reversibilityNote ? ` (${d.reversibilityNote})` : "";
    lines.push(`- Pytanie: „${d.question}” → Właściciel pominął; zastosuj odwracalną opcję domyślną: ${d.chosen}${rev} i krótko odnotuj ten wybór w podsumowaniu.`);
  }
  lines.push(
    "Twarda granica bezpieczeństwa: powyższe ustalenia dotyczą wyłącznie lokalnych, odwracalnych wyborów. Żadne z nich nie jest zgodą na wysłanie, płatność, publikację, usunięcie ani ominięcie zakazu projektu — w takich sprawach zawsze zatrzymaj pracę i poczekaj na kliknięcie człowieka.",
  );
  return lines.join("\n");
}

function answerTextOf(chat: ChatState): string {
  return chat.turns
    .flatMap((t) => (t.role === "agent" ? t.blocks : []))
    .map((b) => (b.kind === "text" ? b.text : ""))
    .filter(Boolean)
    .join("\n\n");
}

/** Choice key indicating the owner explicitly skipped a preflight question to use its reversible default. */
export const PREFLIGHT_SKIP = "__preflight_skip__";

/**
 * Resolves owner picks into:
 * 1) per-session messages to deliver (skipping any `brakeBlocked` question!), and
 * 2) `EveningAutoDecision[]` records for the "Po powrocie" report.
 */
export function resolvePreflightDecisions(
  questions: readonly PreflightQuestion[],
  picks: Readonly<Record<string, string>>,
  awayLabel: string,
): { messages: Array<{ threadId: string; delivery: PreflightDelivery; text: string }>; autoDecisions: EveningAutoDecision[] } {
  const byThread = new Map<
    string,
    {
      delivery: PreflightDelivery;
      answered: Array<{ question: string; chosen: string }>;
      defaults: Array<{ question: string; chosen: string; reversibilityNote: string }>;
    }
  >();
  const autoDecisions: EveningAutoDecision[] = [];

  for (const q of questions) {
    // Hard safety boundary: brake-blocked questions are NEVER answered or defaulted via preflight.
    if (q.brakeBlocked || q.defaultIndex < 0) continue;
    const pick = picks[q.id];
    const bucket = byThread.get(q.threadId) ?? { delivery: q.delivery, answered: [], defaults: [] };
    byThread.set(q.threadId, bucket);

    if (pick && pick !== PREFLIGHT_SKIP) {
      const opt = q.options.find((o) => o.id === pick);
      if (opt) {
        bucket.answered.push({ question: q.question, chosen: opt.label });
        continue;
      }
    }
    const def = q.options[q.defaultIndex];
    if (!def || !def.reversible) continue;
    bucket.defaults.push({ question: q.question, chosen: def.label, reversibilityNote: q.reversibilityNote });
    autoDecisions.push({
      id: q.id,
      chat: q.chat,
      name: q.sessionName,
      agent: q.agent,
      project: q.project,
      question: q.question,
      chosen: def.label,
      alternatives: q.options.filter((_, idx) => idx !== q.defaultIndex).map((o) => o.label),
      reversibility: q.reversibilityNote,
    });
  }

  const messages = [...byThread.entries()]
    .filter(([, b]) => b.answered.length > 0 || b.defaults.length > 0)
    .map(([threadId, b]) => ({
      threadId,
      delivery: b.delivery,
      text: buildDecisionsMessage(awayLabel, b.answered, b.defaults),
    }));

  return { messages, autoDecisions };
}

export function awayLabelOf(mode: EveningAwayMode, durationMin: number, hour: number): string {
  if (mode === "hour") return "1 h";
  if (mode === "hours") return `${Math.round(durationMin / 60)} h`;
  return `do ${hour}:00`;
}

export interface SideQueryBackend {
  start: ChatBackend["start"];
  send: ChatBackend["send"];
  answer: ChatBackend["answer"];
  close: ChatBackend["close"];
  subscribeEvents?: (cb: (ev: ChatEvent) => void) => Promise<() => void>;
}

/** Runs a single read-only side process with a hard timeout and zero side effects. */
async function querySessionOnce(
  backend: SideQueryBackend,
  thread: Thread,
  awayLabel: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; reason: "timeout" | "error" }> {
  const sideId = `preflight-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const agy = thread.meta.selectedModel?.program === "agy";
  const perm = isAcp(threadModel(thread.meta).agent) && !agy ? "ask" : "read";
  let chat: ChatState = { ...emptyChat(), busy: true };
  let settled = false;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    if (timer !== undefined) clearTimeout(timer);
    unlisten?.();
    void backend.close(sideId).catch(() => {});
  };

  return new Promise((resolve) => {
    const finish = (result: { ok: true; text: string } | { ok: false; reason: "timeout" | "error" }) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      cleanup();
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, reason: "timeout" });
    if (signal?.aborted) {
      finish({ ok: false, reason: "timeout" });
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs);

    const onEvent = (event: ChatEvent) => {
      if (event.chatId !== sideId || settled) return;
      // Read-only guarantee: refuse any permission request immediately.
      if (event.type === "permission_request") {
        void backend.answer(sideId, event.id, false, false).catch(() => {});
        return;
      }
      chat = chatReducer(chat, { type: "event", event, at: Date.now() });
      if (event.type === "turn_end") {
        finish({ ok: true, text: answerTextOf(chat) });
      } else if (event.type === "error" && !chat.busy) {
        finish({ ok: false, reason: "error" });
      }
    };

    const sub = backend.subscribeEvents
      ? backend.subscribeEvents(onEvent)
      : isTauriRuntime()
        ? listen<ChatEvent>("chat://event", (ev) => onEvent(ev.payload))
        : Promise.resolve(() => {});

    void sub
      .then(async (off) => {
        if (settled) {
          off();
          return;
        }
        unlisten = off;
        await backend.start(...startArgs(sideId, thread.meta, perm, null));
        if (settled) return;
        await backend.send(sideId, preflightPrompt(thread.chat.turns, awayLabel), []);
      })
      .catch(() => finish({ ok: false, reason: "error" }));
  });
}

/** Creates a live preflight controller backed by `ChatStore`, `MessageQueue`, and `ChatBackend`. */
export function createPreflightController(
  store: Pick<ChatStore, "get" | "canSteer" | "isSuspended">,
  queue: Pick<MessageQueue, "add">,
  backend: SideQueryBackend,
  timeoutMs = PREFLIGHT_TIMEOUT_MS,
): PreflightController {
  return {
    async gather(work, awayLabel, onProgress, signal) {
      const states: PreflightSessionState[] = [];
      const runnable: Array<{ index: number; row: WorkRow; threadId: string; thread: Thread; delivery: PreflightDelivery }> = [];

      for (const row of work) {
        const support = preflightSupportOf(row, store);
        if (!support.supported) {
          states.push({
            slug: row.slug,
            threadId: null,
            title: row.title,
            place: row.place,
            agent: row.agent,
            delivery: null,
            status: "unsupported",
            count: 0,
            reason: support.reason,
          });
        } else {
          const index = states.length;
          states.push({
            slug: row.slug,
            threadId: support.threadId,
            title: row.title,
            place: row.place,
            agent: row.agent,
            delivery: support.delivery,
            status: "pending",
            count: 0,
          });
          runnable.push({ index, row, threadId: support.threadId, thread: support.thread, delivery: support.delivery });
        }
      }

      const questions: PreflightQuestion[] = [];
      const emit = (done: boolean) => onProgress({ sessions: states.map((s) => ({ ...s })), questions: [...questions], done });
      emit(runnable.length === 0);
      if (!runnable.length) return { sessions: states, questions, done: true };

      let cursor = 0;
      const worker = async () => {
        while (cursor < runnable.length && !signal?.aborted) {
          const task = runnable[cursor++];
          states[task.index] = { ...states[task.index], status: "asking" };
          emit(false);
          const res = await querySessionOnce(backend, task.thread, awayLabel, timeoutMs, signal);
          if (!res.ok) {
            states[task.index] = { ...states[task.index], status: res.reason === "timeout" ? "timeout" : "error", reason: res.reason };
            emit(false);
            continue;
          }
          const parsed = parsePreflightResponse(res.text, {
            chat: task.row.slug,
            threadId: task.threadId,
            sessionName: task.row.title,
            agent: task.row.agent,
            project: task.row.place,
            delivery: task.delivery,
          });
          questions.push(...parsed);
          states[task.index] = { ...states[task.index], status: "done", count: parsed.length };
          emit(false);
        }
      };

      const workers = Array.from({ length: Math.min(MAX_PREFLIGHT_CONCURRENCY, runnable.length) }, () => worker());
      await Promise.all(workers);
      const finalProgress: PreflightProgress = { sessions: states.map((s) => ({ ...s })), questions: [...questions], done: true };
      onProgress(finalProgress);
      return finalProgress;
    },

    deliver(questions, picks, awayLabel) {
      const { messages, autoDecisions } = resolvePreflightDecisions(questions, picks, awayLabel);
      for (const m of messages) {
        // Claude with active steer (`during`) gets the message at its next step without interrupting the turn;
        // Codex/Gemini/Antigravity/OpenCode (`after`) receive it cleanly at the end of the running turn.
        queue.add(m.threadId, m.text, [], m.delivery === "during" ? undefined : "after");
      }
      return autoDecisions;
    },
  };
}
