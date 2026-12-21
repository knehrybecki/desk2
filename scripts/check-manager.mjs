import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseManagerPlan, managerWorkflow, readManagerPlan, moveManagerTask, assignManagerTask, managerEditable, nightlyDeskAudit, managerUsage, DESK_PLAN, managerWorkflowPath, managerWorkflowSafe, plannerWorkflow, extractPlan } from "../apps/desktop/src/routes/managerModel.ts";
const markdown = "# Ulepszenie\n## form | Formularz\nGotowe, gdy:\n- [ ] Zapis przyjmuje dane.\n- [ ] Błędne dane pokazują komunikat.\n## tests | Regresja\nZależy od: form\nGotowe, gdy:\n- [ ] Testy formularza przechodzą.";
const plan = () => parseManagerPlan(markdown);
const workflow = () => managerWorkflow(plan(), "manager-test", "/workspace/project");

test("plan requires concrete criteria for every task", () => assert.throws(() => parseManagerPlan("# Plan\n## a | Zmiana"), /Gotowe/));
test("preserves criteria and dependencies without calling a model", () => {
  assert.equal(plan().tasks.length, 2);
  assert.deepEqual(plan().tasks[1].dependsOn, ["form"]);
  assert.equal(plan().tasks[0].doneWhen.length, 2);
});
test("reject duplicate task identities", () => assert.throws(() => parseManagerPlan(markdown + "\n## form | Duplikat\nGotowe, gdy:\n- [ ] Dowód"), /identyfikator/));
test("reject unknown dependencies", () => assert.throws(() => parseManagerPlan(markdown.replace("Zależy od: form", "Zależy od: other")), /zależno/));
test("reject cycles", () => assert.throws(() => parseManagerPlan(markdown.replace("## form | Formularz", "## form | Formularz\nZależy od: tests")), /cykl/));
test("reject traversal identifiers and excess input", () => {
  assert.throws(() => parseManagerPlan(markdown.replace("## form", "## ../form")), /identyfikator/);
  assert.throws(() => parseManagerPlan("a".repeat(65_537)), /długi/);
});
test("reject unparsed instructions before a task heading", () => assert.throws(() => parseManagerPlan("Run everything\n" + markdown), /nagłów/));
test("one isolated worktree per task and no full-permission node", () => {
  const wf = workflow();
  assert.equal(wf.nodes.filter(n => n.mode === "worktree").length, 2);
  assert.ok(wf.nodes.every(n => n.mode !== "full" && n.handover === true && n.requireApproval === false));
  assert.equal(managerWorkflowPath(wf, "form"), "/workspace/project-worktrees/manager-test/task-form");
});
test("review waits for implementation, downstream tasks wait for review", () => {
  const wf = workflow();
  assert.ok(wf.edges.some(e => e.from === "task-form" && e.to === "review-form"));
  assert.ok(wf.edges.some(e => e.from === "review-form" && e.to === "task-tests"));
  const worker = wf.nodes.find(n => n.id === "task-form");
  const reviewer = wf.nodes.find(n => n.id === "review-form");
  assert.equal(worker.agent, "auto");
  assert.equal(reviewer.agent, "auto");
  assert.equal(reviewer.reviews, "task-form", "the engine runs the review on another provider than the writer");
  assert.equal(worker.reviews ?? "", "");
  assert.equal(reviewer.mode, "read-only");
  assert.match(reviewer.task, /project-worktrees\/manager-test\/task-form/);
  assert.match(reviewer.task, /DONE \/ PARTIAL \/ MISSING/);
});
test("saved JSON plan roundtrips without losing done criteria", () => assert.deepEqual(readManagerPlan(workflow()), plan()));
test("forged metadata is rejected", () => {
  const wf = workflow();
  wf.nodes[0].task = JSON.stringify({ kind: "desk-manager-plan", version: 1, plan: { title: "x", tasks: [{ id: "../bad" }] } });
  assert.equal(readManagerPlan(wf), null);
});
test("workflow ids and project paths are validated", () => {
  assert.throws(() => managerWorkflow(plan(), "../escape", "/workspace/project"));
  assert.throws(() => managerWorkflow(plan(), "manager-test", "relative/path"));
});
test("human approvals cannot be replaced by agent outputs", () => {
  const source = readFileSync(new URL("../apps/desktop/src/routes/managerModel.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /workflowApprove\(|automationsRunNow\(|git merge|git push|rm -rf/);
  assert.equal(workflow().nodes.some(n => n.id === "release-review"), false, "the gate replaces the model-written release review");
  assert.match(workflow().nodes.find(n => n.id === "review-form").task, /Nie scalaj/);
});
test("reorder keeps dependencies and cannot cross prerequisite", () => {
  assert.throws(() => moveManagerTask(plan(), "tests", -1), /zależno/);
  const p = plan(); p.tasks[1].dependsOn = [];
  assert.deepEqual(moveManagerTask(p, "tests", -1).tasks.map(t => t.id), ["tests", "form"]);
  assert.deepEqual(p.tasks.map(t => t.id), ["form", "tests"]);
});
test("explicit assignment pins the worker, the review stays Auto and independent", () => {
  const p = assignManagerTask(plan(), "form", "claude", "own-account");
  const wf = managerWorkflow(p, "manager-test", "/workspace/project");
  assert.equal(wf.nodes.find(n => n.id === "task-form").accountId, "own-account");
  assert.equal(wf.nodes.find(n => n.id === "task-form").agent, "claude");
  assert.equal(wf.nodes.find(n => n.id === "review-form").agent, "auto");
  assert.equal(assignManagerTask(p, "form", "auto", "own-account").tasks[0].accountId, "", "Auto picks the account itself");
  assert.throws(() => assignManagerTask(p, "form", "gemini", ""), /obsług/);
});
test("tasks default to Auto and may name an executor", () => {
  assert.ok(plan().tasks.every(t => t.agent === "auto"));
  const p = parseManagerPlan(markdown.replace("## form | Formularz", "## form | Formularz\nWykonawca: codex"));
  assert.equal(p.tasks[0].agent, "codex");
  assert.throws(() => parseManagerPlan(markdown.replace("## form | Formularz", "## form | Formularz\nWykonawca: gemini")), /Wykonawca/);
});
test("a reassigned executor is not tampering, a forged mode or approval is", () => {
  const wf = workflow();
  wf.nodes.find(n => n.id === "task-form").agent = "codex";
  assert.equal(managerWorkflowSafe(wf), true);
  wf.nodes.find(n => n.id === "task-form").agent = "gemini";
  assert.equal(managerWorkflowSafe(wf), false);
  wf.nodes.find(n => n.id === "task-form").agent = "auto";
  wf.nodes.find(n => n.id === "review-form").reviews = "task-tests";
  assert.equal(managerWorkflowSafe(wf), false);
});
test("goal planner is a read-only Auto step that carries the goal as data", () => {
  const wf = plannerWorkflow("Dodaj eksport do CSV", "manager-goal-abc", "/workspace/project");
  assert.equal(wf.nodes.length, 1);
  assert.equal(wf.nodes[0].mode, "read-only");
  assert.equal(wf.nodes[0].agent, "auto");
  assert.match(wf.nodes[0].task, /Gotowe, gdy:/);
  assert.match(wf.nodes[0].task, /Dodaj eksport do CSV/);
  assert.equal(readManagerPlan(wf), null, "a planner never shows up as a plan");
  assert.throws(() => plannerWorkflow("  ", "manager-goal-abc", "/workspace/project"), /cel/);
  assert.throws(() => plannerWorkflow("x", "manager-abc", "/workspace/project"), /identyfikator/);
});
test("the plan is cut out of an agent answer and must parse", () => {
  const answer = "Oto plan:\n```markdown\n" + markdown + "\n```\nPowodzenia";
  assert.deepEqual(parseManagerPlan(extractPlan(answer).replace(/\nPowodzenia$/, "")), plan());
  assert.throws(() => extractPlan("Brak planu"), /nagłówka/);
});
test("paused and finished runs cannot be silently edited or reassigned", () => {
  const wf = workflow();
  assert.equal(managerEditable({ ...wf, runState: "idle", seq: 0 }), true);
  assert.equal(managerEditable({ ...wf, runState: "paused", seq: 1 }), false);
  assert.equal(managerEditable({ ...wf, runState: "done", seq: 1 }), false);
  wf.nodes[1].status = "completed";
  assert.equal(managerEditable({ ...wf, runState: "idle", seq: 1 }), false);
});
test("night audit local, read only, daily bounded and starts paused", () => {
  const bot = nightlyDeskAudit("/workspace/project");
  assert.equal(bot.host, "local");
  assert.equal(bot.paused, true);
  assert.equal(bot.dailyLimit, 1);
  assert.deepEqual(bot.permissions, { mode: "read", allowedTools: ["Read", "Glob", "Grep"] });
  assert.deepEqual(bot.replies, ["inApp"]);
  assert.match(bot.prompt, /TODO\(backend\)/);
  assert.match(bot.prompt, /wkrótce/);
  assert.deepEqual(bot.triggers, [{ kind: "schedule", cron: "0 3 * * *" }]);
});
test("Plan Desku has real criteria and no demo run state", () => {
  const p = parseManagerPlan(DESK_PLAN);
  assert.ok(p.tasks.length >= 2 && p.tasks.every(t => t.doneWhen.length > 0));
  assert.ok(managerWorkflow(p, "manager-desk", "/workspace/desk").nodes.every(n => n.status === "pending"));
});
test("unknown limits remain unknown, not zero consumption", () => {
  assert.equal(managerUsage("acc", []), null);
  assert.equal(managerUsage("acc", [{ accountId: "acc", agent: "claude", windows: [] }]), null);
  assert.equal(managerUsage("acc", [{ accountId: "acc", agent: "claude", windows: [{ label: "5h", usedPercent: NaN, resetsAt: 0 }] }]), null);
});
test("known usage uses the most constrained window", () => assert.equal(managerUsage("acc", [{ accountId: "acc", agent: "claude", windows: [{ label: "5h", usedPercent: 70, resetsAt: 123 }, { label: "7d", usedPercent: 100, resetsAt: 456 }] }]), 100));
test("manager UI wired to native APIs, no background approval or audit launch", () => {
  const ui = readFileSync(new URL("../apps/desktop/src/routes/manager.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../apps/desktop/src/routes/workflow.tsx", import.meta.url), "utf8");
  assert.match(route, /ManagerPanel/);
  for (const name of ["workflowSave", "workflowRun", "workflowPause", "automationsCreate", "workflowReassign", "workflowNodeOutput", "managerGateStart", "managerGateStatus"]) assert.match(ui, new RegExp(name));
  assert.doesNotMatch(ui, /workflowApprove\(|automationsRunNow\(|automationsPause\(/);
});

test("tampering with a saved mode or approval never passes the manager run guard", async () => {
  const { managerWorkflowSafe } = await import("../apps/desktop/src/routes/managerModel.ts");
  const wf = workflow();
  assert.equal(managerWorkflowSafe(wf), true);
  wf.nodes[1].mode = "full";
  assert.equal(managerWorkflowSafe(wf), false);
  wf.nodes[1].mode = "worktree";
  wf.nodes[1].requireApproval = true;
  assert.equal(managerWorkflowSafe(wf), false);
});
test("missing and non-string ids in restored metadata are invalid", () => {
  const wf = workflow(), parsed = plan();
  parsed.tasks = [parsed.tasks[0]];
  delete parsed.tasks[0].id;
  wf.nodes[0].task = JSON.stringify({ kind: "desk-manager-plan", version: 1, plan: parsed });
  assert.equal(readManagerPlan(wf), null);
});
test("Windows worktree paths remain distinct per task", () => {
  const wf = managerWorkflow(plan(), "manager-test", "C:\\work\\project");
  assert.notEqual(managerWorkflowPath(wf, "form"), managerWorkflowPath(wf, "tests"));
  assert.equal(managerWorkflowPath(wf, "form"), "C:\\work\\project-worktrees/manager-test/task-form");
});
