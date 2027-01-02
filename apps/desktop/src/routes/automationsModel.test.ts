import { describe, expect, it } from "vitest";
import type { AgentInfo, Bot, BotRun } from "@desk2/protocol";
import { AGENTS, installedBotAgentIds, resolveBotThreadModel, botAttentionReason, botView, chatRuns, fmtDuration,fmtRunTime, isJob, jobView, scheduleLabel, draftFromSpec, specFromDraft, specOf, MEMORY_MAX_BYTES, trimMemory, validLimit } from "./automationsModel";

const bot = (over: Partial<Bot> = {}): Bot => ({
  id: "b1", createdMs: 0, name: "Poranne", avatar: "#34d399", prompt: "Zbierz commity", host: "local", agent: "claude",
  projectPath: "projects/acme-crm", triggers: [{ kind: "schedule", cron: "30 8 * * *" }],
  permissions: { mode: "ask", allowedTools: [] }, replies: ["inApp"], dailyLimit: null, paused: false, ...over,
});
const run = (over: Partial<BotRun>): BotRun => ({ id: "r", botId: "b1", trigger: "schedule", startedMs: 0, endedMs: 36_000, status: "ok", summary: "ok", ...over });

describe("the runs in the conversation of a bot", () => {
  const ids = (runs: BotRun[]) => runs.map((r) => r.id);

  it("shows those since the conversation began, oldest first, and always the newest", () => {
    const runs = [run({ id: "c", startedMs: 30 }), run({ id: "a", startedMs: 10 }), run({ id: "b", startedMs: 20 })];
    expect(ids(chatRuns(runs, false, undefined))).toEqual(["a", "b", "c"]);
    expect(ids(chatRuns(runs, false, 15))).toEqual(["b", "c"]);
    expect(ids(chatRuns(runs, false, 99))).toEqual(["c"]);
    const many = Array.from({ length: 30 }, (_, i) => run({ id: String(i), startedMs: i }));
    expect(ids(chatRuns(many, false, undefined))).toEqual(many.slice(10).map((r) => r.id));
  });

  it("keeps a quiet run quiet, but not a failed one", () => {
    const runs = [run({ id: "quiet", summary: "[NO_ACTION] all clear" }), run({ id: "failed", startedMs: 1, status: "failed", summary: "[NO_ACTION] boom" })];
    expect(ids(chatRuns(runs, true, undefined))).toEqual(["failed"]);
    expect(ids(chatRuns(runs, false, undefined))).toEqual(["quiet", "failed"]);
  });

  it("shows a run with cases for the owner, whatever its marker says", () => {
    const shown = (summary: string) => ids(chatRuns([run({ summary })], true, undefined)).length === 1;
    for (const heading of ["Pilne", "Ważne", "Urgent", "Important"]) {
      expect(shown(`[NO_ACTION]\n## ${heading}\n- **Disk full.**`), heading).toBe(true);
    }
    // As in `is_no_action_summary` of automations.rs, which decides about the notification.
    expect(shown("[NO_ACTION]\n## Do wiadomości\n- Copy done.")).toBe(false);
    expect(shown("[NO_ACTION]\n## Pilne\nBrak.")).toBe(false);
  });

  it("shows a repeated skip once and no skipped event", () => {
    const skipped = (id: string, startedMs: number, trigger = "schedule") => run({ id, startedMs, trigger, status: "skipped", summary: "daily run limit reached" });
    expect(ids(chatRuns([skipped("1", 1), skipped("2", 2), skipped("3", 3, "git-push"), run({ id: "4", startedMs: 4 }), skipped("5", 5)], false, undefined)))
      .toEqual(["2", "4", "5"]);
  });
});

describe("automations model", () => {
  it("splits timed bots from event bots and names the schedule", () => {
    expect(isJob(bot())).toBe(true);
    expect(isJob(bot({ triggers: [{ kind: "gitPr" }] }))).toBe(false);
    expect(scheduleLabel(bot())).toBe("Codziennie o 8:30");
    expect(scheduleLabel(bot({ triggers: [{ kind: "schedule", cron: "5 4 * * 2" }] }))).toBe("Cron 5 4 * * 2");
    expect(scheduleLabel(bot({ triggers: [{ kind: "gitPr" }] }))).toBe("Nowy lub zmieniony PR");
  });

  it("formats durations and run times", () => {
    expect(fmtDuration(3800)).toBe("3,8 s");
    expect(fmtDuration(36_000)).toBe("36 s");
    expect(fmtDuration(251_000)).toBe("4 min 11 s");
    const now = new Date(2026, 11, 20, 12, 0).getTime();
    expect(fmtRunTime(new Date(2026, 11, 20, 8, 30).getTime(), now)).toBe("Dziś 08:30");
    expect(fmtRunTime(new Date(2026, 11, 19, 8, 30).getTime(), now)).toBe("Wczoraj 08:30");
    expect(fmtRunTime(new Date(2026, 11, 14, 7, 0).getTime(), now)).toBe("14.12 07:00");
    expect(fmtRunTime(new Date(2026, 4, 3, 7, 5).getTime(), now)).toBe("03.05 07:05");
  });

  it("builds job and bot views from runs", () => {
    const now = new Date(2026, 11, 20, 12, 0).getTime();
    const runs = [run({ startedMs: now - 1000, status: "failed", summary: "boom" }), run({ id: "r2", startedMs: now - 5000 })];
    const j = jobView(bot(), runs, now);
    expect(j.project).toBe("acme-crm");
    expect(j.history[0]).toMatchObject({ failed: true, result: "boom" });
    expect(botView(bot({ permissions: { mode: "read", allowedTools: [] } }), runs, now)).toMatchObject({ access: "Tylko odczyt", last: "boom" });
  });

  it("keeps agent, replies and an optional positive integer daily limit", () => {
    const d = { ...draftFromSpec("projects/acme-crm"), name: " Raport ", prompt: "Zrób", agent: "codex", preset: 1 };
    expect(specFromDraft(d)).toMatchObject({
      name: "Raport", agent: "codex", triggers: [{ kind: "schedule", cron: "0 9 * * 1-5" }],
      permissions: { mode: "yolo", allowedTools: [] }, projectPath: "projects/acme-crm", dailyLimit: null,
    });
    expect(specFromDraft({ ...d, dailyLimit: "3", replies: ["notification", "phonePush"] })).toMatchObject({
      dailyLimit: 3, replies: ["notification", "phonePush"],
    });
    for (const bad of ["0", "-1", "1.5", "1e2", "4294967296", "NaN"]) expect(validLimit(bad)).toBe(false);
    expect(specFromDraft({ ...d, preset: 3 }).triggers).toEqual([{ kind: "schedule", cron: "*/15 * * * *" }]);
    expect(specFromDraft({ ...d, preset: 4, cron: "0 7 * * 1" }).triggers).toEqual([{ kind: "schedule", cron: "0 7 * * 1" }]);
  });

  it("round trips template defaults with custom schedules, permissions, avatars and extra triggers", () => {
    const base = specFromDraft({ ...draftFromSpec("project"), name: "Test", prompt: "Hello" });
    for (const triggers of [
      [{ kind: "webhook", path: "repair" }, { kind: "manual" }],
      [{ kind: "gitPr" }], [{ kind: "schedule", cron: "30 8 * * 1-5" }],
      [{ kind: "testResult", failuresOnly: false }, { kind: "testResult", branch: "dev", failuresOnly: true }],
      [{ kind: "gitIssue", label: "błąd" }, { kind: "gitIssue", label: "docs" }, { kind: "gitPr" }],
      [{ kind: "gitPush", branch: "feature/foo" }], [{ kind: "fileChange", glob: "src/**/*.ts" }],
    ] satisfies (typeof base.triggers)[]) {
      const spec = { ...base, avatar: "bot-pr", permissions: { ...base.permissions, mode: "read" as const }, triggers };
      expect(specFromDraft(draftFromSpec("project", spec))).toEqual(spec);
    }
    const repair = bot({ triggers: [{ kind: "webhook", path: "repair" }, { kind: "manual" }] });
    expect(isJob(repair)).toBe(false);
    expect(scheduleLabel(repair)).toContain("repair");
  });

  it("keeps unsupported hosts out of the runnable controls and explains skipped runs", () => {
    expect(jobView(bot({ host: "server" }), [], 0).supported).toBe(false);
    const skipped = run({ status: "skipped", summary: "daily run limit reached" });
    expect(jobView(bot(), [skipped], 0).history[0]).toMatchObject({
      skipped: true, result: "Osiągnięto dzienny limit uruchomień",
    });
  });

  it("exposes live webhookUrl without leaking it into BotSpec and trims memory from the start", () => {
    const b = bot({ triggers: [{ kind: "webhook", path: "hook" }], webhookUrl: "http://127.0.0.1:43210/hook" });
    expect(botView(b, [], 0)).toMatchObject({ webhook: true, webhookUrl: "http://127.0.0.1:43210/hook", webhookOffline: false });
    expect("webhookUrl" in specOf(b)).toBe(false);
    const big = `OLD\n${"x".repeat(MEMORY_MAX_BYTES)}\nNEW`;
    const trimmed = trimMemory(big);
    expect(trimmed.trimmed).toBe(true);
    expect(new TextEncoder().encode(trimmed.text).length).toBeLessThanOrEqual(MEMORY_MAX_BYTES);
    expect(trimmed.text.includes("OLD")).toBe(false);
    expect(trimmed.text.endsWith("NEW")).toBe(true);
  });
});

describe("a bot on Mistral Vibe", () => {
  const vibe = { id: "mistral-vibe", name: "Mistral Vibe", command: "vibe", installed: true } as AgentInfo;

  it("is a choice only where Vibe is installed", () => {
    expect(installedBotAgentIds([vibe])).toEqual(["auto", "mistral-vibe"]);
    expect(installedBotAgentIds([{ ...vibe, installed: false }])).toEqual(["auto"]);
    expect(AGENTS["mistral-vibe"]).toBe("Mistral Vibe");
  });

  it("talks with Vibe also when no model is chosen", () => {
    const thread = resolveBotThreadModel({ agent: "mistral-vibe", model: "", effort: "" });
    expect(thread.selectedModel).toEqual({ agent: "mistral-vibe", id: "", name: "Mistral Vibe", efforts: [], effort: null });
    expect(resolveBotThreadModel({ agent: "claude", model: "", effort: "" }).selectedModel?.agent).toBe("claude");
  });
});

describe("real automation channels and review", () => {
  it("round trips email recipient and text-only Grok review", () => {
    const original = bot({ replies: ["inApp", "email"] as Bot["replies"], ...{ emailTo: "owner@example.test", reviewWithGrok: true } });
    expect(specFromDraft(draftFromSpec("work/project", original))).toMatchObject({
      replies: ["inApp", "email"], emailTo: "owner@example.test", reviewWithGrok: true,
    });
  });
  it("round trips the opted-in remote report without changing its host", () => {
    const original = bot({ host: "reports", projectPath: "/srv/project", permissions: { mode: "read", allowedTools: [] }, remoteReport: true });
    expect(specFromDraft(draftFromSpec("", original))).toMatchObject({ host: "reports", remoteReport: true });
    expect(jobView(original, [], 0).supported).toBe(true);
  });
  it("round trips OpenBot failover and quiet proactive alert settings", () => {
    const original = bot({
      autoFailover: true,
      fallbackAgent: "codex",
      fallbackModel: "gpt-5.3-codex",
      fallbackEffort: "medium",
      quietWhenNoAction: true,
    });
    expect(specFromDraft(draftFromSpec("work/project", original))).toMatchObject({
      autoFailover: true,
      fallbackAgent: "codex",
      fallbackModel: "gpt-5.3-codex",
      fallbackEffort: "medium",
      quietWhenNoAction: true,
    });
  });
  it("round trips limit reserve and stop-after-empty-runs settings and formats attention reasons", () => {
    const def = draftFromSpec("work/project");
    expect(def.minLimitReservePct).toBe(30);
    expect(def.stopAfterEmptyRuns).toBe(true);
    expect(specFromDraft({ ...def, minLimitReservePct: 0, stopAfterEmptyRuns: false })).toMatchObject({
      minLimitReservePct: 0,
      stopAfterEmptyRuns: false,
    });
    expect(botAttentionReason(bot({ paused: true, pauseReason: { kind: "emptyRuns", count: 3, atMs: 1 } }))).toEqual({
      tone: "rose",
      text: "Wstrzymany: 3 puste przebiegi z rzędu",
      canResume: true,
    });
    expect(botAttentionReason(bot({ paused: false, waitingLimit: { leftPct: 18, requiredPct: 30, resetsMs: 1000 } }))).toEqual({
      tone: "amber",
      text: "Czeka na zapas limitu: zostało 18%, wymagane 30%",
      canResume: false,
    });
    expect(botAttentionReason(bot({ paused: false }))).toBeNull();
  });
});
