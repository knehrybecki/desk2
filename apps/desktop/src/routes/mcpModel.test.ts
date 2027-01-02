import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { McpActionLogEntry, McpStatus } from "@desk2/protocol";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { formatMcpDecision, formatMcpTime, formatMcpTodayUsage, lazyMcpServerRows, mcpLogRows, totalMcpReads } from "./mcpModel";
import { Component as OptionsLogic } from "./dc/options.logic";
import optionsTemplate from "./dc/options.tpl.html?raw";
import { Component as AutomationsLogic } from "./dc/automations.logic";
import automationsTemplate from "./dc/automations.tpl.html?raw";

const SAMPLE_STATUS: McpStatus = {
  enabled: true,
  dailyLimit: 50,
  running: true,
  port: 49152,
  activeSessions: 2,
  todayCounts: { claude: 3, codex: 1 },
  managerCounts: {},
  managerLimit: 300,
  readCounts: { claude: 7, codex: 2 },
  error: null,
};

const SAMPLE_LOG: McpActionLogEntry[] = [
  {
    id: "log-1",
    agent: "claude",
    session: "acme-1",
    tool: "create_bot",
    argsSummary: '{"name":"PR Bot"}',
    decision: "approved",
    decidedBy: "desktop",
    tsMs: new Date(2026, 11, 20, 14, 5, 9).getTime(),
    ok: true,
    result: "created bot PR Bot (bot-1)",
  },
  {
    id: "log-2",
    agent: "codex",
    session: "acme-codex-1",
    tool: "notify_owner",
    argsSummary: '{"title":"Hi"}',
    decision: "denied",
    decidedBy: "phone",
    tsMs: new Date(2026, 11, 20, 14, 1, 0).getTime(),
    ok: false,
    result: "Owner denied desk.notify_owner (via phone)",
  },
  {
    id: "log-3",
    agent: "gemini",
    session: "acme-gemini-1",
    tool: "delete_bot",
    argsSummary: '{"id":"bot-1"}',
    decision: "blocked",
    decidedBy: null,
    tsMs: new Date(2026, 11, 20, 13, 59, 0).getTime(),
    ok: false,
    result: "hard limit: tool 'delete_bot' is forbidden",
  },
];

describe("mcpModel helpers", () => {
  it("formats timestamps, decisions, read totals and daily usage", () => {
    expect(formatMcpTime(new Date(2026, 11, 20, 9, 7, 3).getTime())).toBe("09:07:03");
    expect(formatMcpDecision({ decision: "approved", decidedBy: "desktop" })).toEqual({
      text: "Zatwierdzono (desktop)",
      tone: "badge--emerald",
    });
    expect(formatMcpDecision({ decision: "denied", decidedBy: "phone" })).toEqual({
      text: "Odrzucono (phone)",
      tone: "t-rose",
    });
    expect(formatMcpDecision({ decision: "timeout", decidedBy: null })).toEqual({
      text: "Upłynął czas",
      tone: "t-amber",
    });
    expect(formatMcpDecision({ decision: "limitExceeded", decidedBy: null })).toEqual({
      text: "Limit dzienny",
      tone: "t-rose",
    });
    expect(totalMcpReads(SAMPLE_STATUS)).toBe(9);
    expect(totalMcpReads(null)).toBe(0);
    expect(formatMcpTodayUsage(SAMPLE_STATUS, 50)).toBe("claude: 3/50 · codex: 1/50");
    expect(formatMcpTodayUsage({ todayCounts: {}, dailyLimit: 50 }, 50)).toBe("");
    expect(formatMcpTodayUsage({ ...SAMPLE_STATUS, managerCounts: { claude: 12 } }, 50)).toBe("claude: 3/50 · codex: 1/50 · Kierownik (claude): 12/300");
    expect(formatMcpDecision({ decision: "automatic", decidedBy: "manager-yolo" })).toEqual({ text: "Bez pytania (manager-yolo)", tone: "badge--emerald" });
  });

  it("maps lazy MCP servers to states with eager override and error precedence", () => {
    const rows = lazyMcpServerRows({
      enabled: true,
      servers: [
        { id: "browser-use", name: "browser-use", command: "uvx browser-use", state: "waiting", eager: false, builtin: false, toolsCount: 4, cacheUpdatedAt: 100, error: null, errorDetail: null },
        { id: "osmates", name: "osmates", command: "osmates mcp", state: "running", eager: false, builtin: false, toolsCount: 18, cacheUpdatedAt: 100, error: null, errorDetail: null },
        { id: "watcher", name: "watcher", command: "node watch.js", state: "waiting", eager: true, builtin: false, toolsCount: 6, cacheUpdatedAt: 100, error: null, errorDetail: null },
        { id: "broken", name: "broken", command: "npx broken", state: "waiting", eager: false, builtin: false, toolsCount: 0, cacheUpdatedAt: 0, error: "ENOENT", errorDetail: "not found" },
      ],
    });
    expect(rows.map((r) => [r.id, r.stateLabel, r.stateBadgeClass])).toEqual([
      ["browser-use", "Czeka na użycie", "badge"],
      ["osmates", "Działa", "badge t-emerald"],
      ["watcher", "Zawsze od startu", "badge t-amber"],
      ["broken", "Błąd startu", "badge t-rose"],
    ]);
  });

  it("maps action log entries into display rows", () => {
    const rows = mcpLogRows(SAMPLE_LOG);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      agent: "claude",
      session: "acme-1",
      tool: "desk.create_bot",
      decisionText: "Zatwierdzono (desktop)",
      resultTone: "t-emerald",
    });
    expect(rows[2]).toMatchObject({
      decisionText: "Zablokowano",
      resultTone: "t-rose",
    });
  });
});

describe("Options orchestration MCP switch and daily limit", () => {
  const makeOptions = (layout: Record<string, unknown>, mcpStatus: McpStatus | null = SAMPLE_STATUS) => {
    const patchLayout = vi.fn();
    const toast = vi.fn();
    const logic = new OptionsLogic({
      tab: "orchestration",
      layout,
      keys: {},
      agents: [
        { id: "claude", command: "claude", installed: true, installable: false, builtin: true },
        { id: "codex", command: "codex", installed: true, installable: false, builtin: true },
        { id: "gemini", command: "gemini", installed: true, installable: false, builtin: true },
        { id: "shell", command: "", installed: true, installable: false, builtin: true },
      ],
      projects: [],
      coffee: { helperInstalled: false },
      mcpStatus,
      version: "2.0.0",
      actions: {
        patchLayout,
        toggleDropdown: vi.fn(),
        setKey: vi.fn(),
        addAgent: vi.fn(),
        installAgent: vi.fn(),
        setAutostart: vi.fn(),
        addFolder: vi.fn(),
        removeFolder: vi.fn(),
        revokeCoffee: vi.fn(),
        checkUpdate: vi.fn(),
        installUpdate: vi.fn(),
        copy: vi.fn(),
      },
      go: vi.fn(),
      toast,
      tr: (s: string) => s,
    });
    return { logic, patchLayout, toast };
  };

  it("replaces the mock orchestration skill with the desk MCP switch (on by default) and daily limit", () => {
    const { logic, patchLayout } = makeOptions({});
    const vals = logic.renderVals() as Record<string, any>;
    expect(vals.mcpEnabled).toBe(true);
    expect(vals.mcpDisabled).toBe(false);
    expect(vals.mcpBadgeText).toBe("127.0.0.1:49152");
    expect(vals.mcpLimit.value).toBe(50);
    expect(vals.hasMcpUsage).toBe(true);
    expect(vals.mcpUsageText).toBe("claude: 3/50 · codex: 1/50");
    expect("installOrchSkill" in vals).toBe(false);

    const html = renderToStaticMarkup(renderTemplate(compile(optionsTemplate), vals));
    expect(html).toContain("Serwer MCP");
    expect(html).toContain('aria-label="Serwer MCP desk"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Limit zapisów dziennie na agenta"');
    expect(html).not.toContain("Skill orkiestracji");

    vals.toggleMcp();
    expect(patchLayout).toHaveBeenCalledWith({ mcpEnabled: false });

    vals.mcpLimit.up();
    expect(patchLayout).toHaveBeenCalledWith({ mcpDailyLimit: 51 });
  });

  it("disables the limit stepper when the desk MCP server is turned off", () => {
    const { logic, patchLayout } = makeOptions(
      { mcpEnabled: false, mcpDailyLimit: 25 },
      { ...SAMPLE_STATUS, enabled: false, running: false, port: null },
    );
    const vals = logic.renderVals() as Record<string, any>;
    expect(vals.mcpEnabled).toBe(false);
    expect(vals.mcpDisabled).toBe(true);
    expect(vals.mcpBadgeText).toBe("Wyłączony");
    expect(vals.mcpLimit.atMin).toBe(true);
    expect(vals.mcpLimit.atMax).toBe(true);

    const html = renderToStaticMarkup(renderTemplate(compile(optionsTemplate), vals));
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('disabled=""');

    vals.toggleMcp();
    expect(patchLayout).toHaveBeenCalledWith({ mcpEnabled: true });
  });
});

describe("Automations MCP action log section", () => {
  const makeAutomations = (mcpLog: McpActionLogEntry[], mcpReadTotal: number) =>
    new AutomationsLogic({
      jobs: [],
      bots: [],
      running: new Set(),
      projects: [],
      templates: [],
      templateError: false,
      paired: false,
      mcpLog,
      mcpReadTotal,
      actions: {
        remove: vi.fn(), chooseProject: vi.fn(), retry: vi.fn(),
        setPaused: vi.fn(),
        runNow: vi.fn(),
        setPrompt: vi.fn(),
        memory: vi.fn(),
        saveMemory: vi.fn(),
        copyWebhook: vi.fn(),
        save: vi.fn(),
      },
      toast: vi.fn(),
      tr: (s: string) => s,
    });

  it("renders persisted MCP write log entries and read counter without redesigning Automations", () => {
    const logic = makeAutomations(SAMPLE_LOG, 9);
    const vals = logic.renderVals() as Record<string, any>;
    expect(vals.hasMcpLog).toBe(true);
    expect(vals.mcpLogCount).toBe(3);
    expect(vals.hasMcpReads).toBe(true);
    expect(vals.mcpReadTotal).toBe(9);

    const html = renderToStaticMarkup(renderTemplate(compile(automationsTemplate), vals));
    expect(html).toContain("Dziennik akcji MCP");
    expect(html).toContain("Odczyty: 9");
    expect(html).toContain("desk.create_bot");
    expect(html).toContain("Zatwierdzono (desktop)");
    expect(html).toContain("Odrzucono (phone)");
    expect(html).toContain("Zablokowano");
  });

  it("renders an empty state when no MCP write calls are logged yet", () => {
    const logic = makeAutomations([], 0);
    const vals = logic.renderVals() as Record<string, any>;
    expect(vals.noMcpLog).toBe(true);
    expect(vals.hasMcpLog).toBe(false);
    expect(vals.hasMcpReads).toBe(false);

    const html = renderToStaticMarkup(renderTemplate(compile(automationsTemplate), vals));
    expect(html).toContain("Dziennik akcji MCP");
    expect(html).toContain("Brak zapisanych akcji agentów.");
  });
});
