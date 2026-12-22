import type { FileChange } from "@desk2/protocol";

/** Made-up work of an agent for the browser preview: the answer that the mockup of the chat shows. */

const TEST = `import { afterEach, expect, test } from "vitest";
import { enqueue, queue } from "../src/webhooks/queue";

const event = {
  id: "evt_1042",
  type: "order.created",
  order: "1042",
};

afterEach(async () => {
  await queue.obliterate({ force: true });
});

test("a delivery repeated at the same time makes one job", async () => {
  await Promise.all([enqueue(event), enqueue(event)]);

  const jobs = await queue.getJobs(["waiting", "delayed"]);
  expect(jobs).toHaveLength(1);
  expect(jobs[0].id).toBe(event.id);
});

test("a late copy does not make a second order", async () => {
  const first = await enqueue(event);
  await first.waitUntilFinished();

  // Stripe tries again for three days.
  const second = await enqueue(event);
  expect(second.id).toBe(first.id);
  expect(await queue.count()).toBe(0);
});
`.trimEnd().split("\n");

const QUEUE: FileChange = {
  path: "src/webhooks/queue.ts", kind: "update", added: 5, removed: 1,
  hunks: [{
    old: 9, new: 9,
    lines: [
      " // Every delivery of a webhook goes through this queue.",
      " export async function enqueue(event: WebhookEvent) {",
      "-  return queue.add(\"order\", event);",
      "+  return queue.add(\"order\", event, {",
      "+    jobId: event.id,",
      "+    // Stripe repeats a delivery for up to three days.",
      "+    removeOnComplete: { age: 3 * 24 * 3600 },",
      "+  });",
      " }",
    ],
  }],
};
const TESTS: FileChange = { path: "tests/queue.test.ts", kind: "add", added: TEST.length, removed: 0, hunks: [{ old: 0, new: 1, lines: TEST.map((line) => `+${line}`) }] };
const PLAN: FileChange = {
  path: "docs/plan.md", kind: "update", added: 2, removed: 1,
  hunks: [{ old: 31, new: 31, lines: [" ## Webhooki", "-- [ ] Podwójne zamówienia", "+- [x] Podwójne zamówienia: kluczem zadania jest event.id", "+- [ ] Panel z odrzuconymi dostawami", " "] }],
};

const steps = (done: number) => ["Znaleźć przyczynę duplikatów", "Nadać zadaniom stały klucz", "Dodać test dwóch dostaw naraz", "Sprawdzić na stagingu"]
  .map((text, i) => ({ text, status: i < done ? "done" : i === done ? "running" : "pending" }));

const call = (id: string, name: string, input: object, output = "", more: object = {}, changes?: FileChange[]) => [
  { type: "tool_call", id, name, input: JSON.stringify(input), ...(changes && { changes }) },
  { type: "tool_result", id, ok: true, output, ...(changes && { changes }), ...more },
];

/** The steps of one answer; `id` keeps the calls of two answers apart. */
export function demoWork(id: string): Record<string, unknown>[] {
  return [
    { type: "thinking_delta", text: "Dwa wpisy z tym samym numerem powstają w odstępie sekundy, więc to raczej ponowna dostawa niż podwójne kliknięcie. Trzeba sprawdzić, co jest kluczem zadania w kolejce." },
    { type: "text_delta", text: "Sprawdzam, skąd biorą się duplikaty." },
    { type: "plan", steps: steps(0) },
    ...call(`${id}-r1`, "Read", { file_path: "src/webhooks/queue.ts" }, "export async function enqueue(event: WebhookEvent) {\n  return queue.add(\"order\", event);\n}"),
    ...call(`${id}-r2`, "Read", { file_path: "src/webhooks/handler.ts" }, "export async function handle(request: Request) { … }"),
    ...call(`${id}-r3`, "Read", { file_path: "docs/plan.md" }, "## Webhooki"),
    ...call(`${id}-g1`, "Grep", { pattern: "queue.add" }, "src/webhooks/queue.ts:11"),
    { type: "text_delta", text: "Kolejka nadaje zadaniu losowy numer, więc ponowna dostawa tworzy drugie zadanie. Użyję identyfikatora zdarzenia jako klucza." },
    ...call(`${id}-e1`, "Edit", { file_path: QUEUE.path }, "", {}, [QUEUE]),
    ...call(`${id}-e2`, "Write", { file_path: TESTS.path }, "", {}, [TESTS]),
    ...call(`${id}-b1`, "Bash", { command: "pnpm vitest run tests/queue.test.ts" }, " ✓ tests/queue.test.ts (2 tests) 412ms\n\n Test Files  1 passed (1)\n      Tests  2 passed (2)", { ms: 3_100 }),
    ...call(`${id}-e3`, "Edit", { file_path: PLAN.path }, "", {}, [PLAN]),
    { type: "plan", steps: steps(3) },
  ];
}

export const DEMO_ANSWER = [
  "Gotowe. Druga dostawa tego samego zdarzenia trafia teraz do istniejącego zadania, a test wysyła dwa webhooki naraz i oczekuje jednego wpisu.",
  "Na stagingu sprawdzisz to tak:",
  "```bash\npnpm webhooks:replay evt_1042 --times 2\npnpm queue:count\n```",
  "> Zadania zakończone zostają w kolejce trzy dni, bo tyle Stripe ponawia dostawę.",
].join("\n\n");
