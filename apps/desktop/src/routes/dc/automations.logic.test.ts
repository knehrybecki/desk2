import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BotTemplate } from "@desk2/protocol";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { botView, draftFromSpec, MEMORY_MAX_BYTES, specFromDraft } from "../automationsModel";
import { Component } from "./automations.logic";
import template from "./automations.tpl.html?raw";

const repair: BotTemplate = {
  id: "repair", description: "",
  spec: {
    ...specFromDraft(draftFromSpec("")), name: "Naprawa", prompt: "Napraw", agent: "codex",
    avatar: "bot-fix", triggers: [{ kind: "webhook", path: "repair" }, { kind: "manual" }],
    permissions: { mode: "read", allowedTools: [] }, replies: ["inApp", "notification"],
  },
};
const input = (value: string) => ({ target: { value } });

function screen(paired = false, lang: "pl" | "en" = "pl") {
  const actions = {
    runNow: vi.fn(), setPaused: vi.fn(), copyWebhook: vi.fn(), save: vi.fn(), setPrompt: vi.fn(),
    memory: vi.fn(async () => "Z dysku"), saveMemory: vi.fn(),
  };
  const bot = botView({ id: "b", createdMs: 1, ...repair.spec }, [], 0);
  const tr = makeTr(lang);
  const toast = vi.fn();
  const logic = new Component({
    actions, tr, toast, templates: [repair], templateError: false, paired, jobs: [], bots: [bot], running: new Set(),
    projects: [{ path: "work/project", name: "project", isGit: true, worktreeOf: null, lastActiveMs: 1, claudeSessions: 0 }],
  });
  const view = () => logic.renderVals();
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), tr)));
  return { actions, view, html, toast, logic };
}

describe("automation dialog and cards", () => {
  it("fills the dialog from the supplied template and saves changes to the chosen channels", async () => {
    const { actions, view, html } = screen(true);
    view().newJob();
    view().pickTemplate(input("repair"));
    expect(html()).toContain("Napraw");
    expect(html()).toContain("Ścieżka webhooka");
    expect(view().draft.permissions.mode).toBe("read");
    view().typeLimit(input("4"));
    view().channels.find((c) => c.id === "inApp")!.toggle();
    view().channels.find((c) => c.id === "phonePush")!.toggle();
    await view().saveJob();
    expect(actions.save).toHaveBeenCalledWith({
      ...repair.spec, dailyLimit: 4, projectPath: "work/project", replies: ["notification", "phonePush"],
    }, undefined);
    expect(view().showBots).toBe(true);
    await view().bots[0].copyWebhook();
    expect(actions.copyWebhook).toHaveBeenCalledWith("b");
  });

  it("disables unpaired phone delivery with a reason and offers only supported agents", () => {
    const { view, html } = screen(false, "en");
    view().newJob();
    expect(view().channels.find((c) => c.id === "phonePush")).toMatchObject({ checked: false, disabled: true });
    expect(view().agents.map((a) => a.id)).toEqual(["claude", "codex", "gemini"]);
    expect(html()).toContain("Bots");
    expect(html()).toContain("Pair your phone");
    expect(html().match(/coming soon/g)).toHaveLength(3);
    expect(html()).toContain("Runs per day");
    expect(screen(false, "pl").html()).toContain("Boty");
  });

  it("validates the daily limit and connects all event options to the displayed inputs", async () => {
    const { view, actions } = screen();
    view().newJob();
    view().typeName(input("Bot"));
    view().typePrompt(input("Run"));
    view().typeLimit(input("0"));
    await view().saveJob();
    expect(view().hasError).toBe(true);
    expect(actions.save).not.toHaveBeenCalled();
    view().typeLimit(input("5"));
    view().eventTrigger();
    expect(view().gitPr).toBe(true);
    view().events[1].pick();
    view().typeBranch(input("topic"));
    expect(specFromDraft(view().draft).triggers).toEqual([{ kind: "gitPush", branch: "topic" }]);
    view().events[3].pick();
    view().typeGlob(input("docs/*.md"));
    await view().saveJob();
    expect(actions.save).toHaveBeenCalledWith(expect.objectContaining({
      triggers: [{ kind: "fileChange", glob: "docs/*.md" }], dailyLimit: 5,
    }), undefined);
  });

  it("loads memory from the backend, keeps edits on failure and re-reads on reopen", async () => {
    const { view, actions, html, toast } = screen();
    view().botsTab();
    await view().bots[0].toggleMemory();
    expect(html()).toContain("Z dysku");
    view().bots[0].typeMemory(input("Nowe"));
    actions.saveMemory.mockRejectedValueOnce("Błąd zapisu");
    await view().bots[0].save();
    expect(toast).toHaveBeenCalledWith("Błąd zapisu");
    expect(view().bots[0].memory).toBe("Nowe");
    await view().bots[0].save();
    expect(actions.saveMemory).toHaveBeenCalledWith("b", "Nowe");
    expect(actions.setPrompt).not.toHaveBeenCalled();
    view().bots[0].cancel();
    actions.memory.mockResolvedValueOnce("Nowe");
    await view().bots[0].toggleMemory();
    expect(actions.memory).toHaveBeenCalledTimes(2);
    expect(view().bots[0].memory).toBe("Nowe");
  });

  it("shows and removes additional triggers, clears event triggers on Schedule, and tells the owner when memory is trimmed", async () => {
    const { view, actions, html, toast } = screen();
    const multiSpec = {
      ...repair.spec,
      triggers: [{ kind: "gitPr" as const }, { kind: "gitPush" as const, branch: "main" }],
    };
    const multiBot = botView({ id: "m", createdMs: 2, webhookUrl: "http://127.0.0.1:5050/repair", ...repair.spec }, [], 0);
    expect(multiBot.webhookUrl).toBe("http://127.0.0.1:5050/repair");

    view().newJob();
    const editLogic = new Component({
      actions, tr: makeTr("pl"), toast, templates: [repair], templateError: false, paired: false,
      jobs: [], bots: [botView({ id: "b2", createdMs: 1, ...multiSpec, projectPath: "work/project" }, [], 0)], running: new Set(),
      projects: [{ path: "work/project", name: "project", isGit: true, worktreeOf: null, lastActiveMs: 1, claudeSessions: 0 }],
    });
    const ev = () => editLogic.renderVals();
    ev().bots[0].edit();
    expect(ev().hasAdditional).toBe(true);
    expect(ev().additionalTriggers.map((t) => t.label)).toEqual(["Git push · main"]);
    ev().additionalTriggers[0].remove();
    expect(ev().hasAdditional).toBe(false);
    await ev().saveJob();
    expect(actions.save).toHaveBeenLastCalledWith(expect.objectContaining({
      triggers: [{ kind: "gitPr" }],
    }), "b2");

    // Re-edit and switch to Schedule: event triggers in additional are dropped.
    ev().bots[0].edit();
    ev().timedTrigger();
    expect(ev().hasAdditional).toBe(false);
    expect(specFromDraft(ev().draft).triggers).toEqual([{ kind: "schedule", cron: "30 8 * * *" }]);

    // Saving oversized MEMORY.md trims oldest bytes and notifies the owner via toast.
    ev().botsTab();
    await ev().bots[0].toggleMemory();
    ev().bots[0].typeMemory(input(`OLD\n${"z".repeat(MEMORY_MAX_BYTES)}\nNEW`));
    await ev().bots[0].save();
    expect(toast).toHaveBeenCalledWith("MEMORY.md przycięto do 64 KB (usunięto najstarszą część).");
    expect(actions.saveMemory).toHaveBeenCalled();
    expect(ev().bots[0].memory.endsWith("NEW")).toBe(true);
    expect(ev().bots[0].memory.includes("OLD")).toBe(false);
    // Live webhookUrl renders on the bot card when listening.
    const liveLogic = new Component({
      actions, tr: makeTr("pl"), toast, templates: [repair], templateError: false, paired: false,
      jobs: [], bots: [multiBot], running: new Set(),
      projects: [{ path: "work/project", name: "project", isGit: true, worktreeOf: null, lastActiveMs: 1, claudeSessions: 0 }],
    });
    liveLogic.renderVals().botsTab();
    const liveHtml = renderToStaticMarkup(
      createElement("div", null, renderTemplate(parseTemplate(template), liveLogic.renderVals(), makeTr("pl"))),
    );
    expect(liveHtml).toContain("http://127.0.0.1:5050/repair");
    expect(liveHtml).not.toContain("Webhook nie nasłuchuje.");

    view().botsTab();
    await view().bots[0].toggleMemory();
    expect(html()).toContain("Maks. 64 KB");
  });
});
