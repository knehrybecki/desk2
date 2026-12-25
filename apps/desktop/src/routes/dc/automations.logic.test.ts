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

function screen(paired = false, lang: "pl" | "en" = "pl", channels: { smtpReady?: boolean; grokReady?: boolean; hosts?: string[] } = {}) {
  const actions = {
    remove: vi.fn(), chooseProject: vi.fn(), retry: vi.fn(), runNow: vi.fn(), setPaused: vi.fn(), copyWebhook: vi.fn(), save: vi.fn(), setPrompt: vi.fn(),
    memory: vi.fn(async () => "Z dysku"), saveMemory: vi.fn(),
  };
  const bot = botView({ id: "b", createdMs: 1, ...repair.spec }, [], 0);
  const tr = makeTr(lang);
  const toast = vi.fn();
  const logic = new Component({
    actions, tr, toast, ...channels, templates: [repair], templateError: false, paired, jobs: [], bots: [bot], running: new Set(),
    projects: [{ path: "work/project", name: "project", isGit: true, worktreeOf: null, lastActiveMs: 1, claudeSessions: 0 }],
  });
  const view = () => logic.renderVals();
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), tr)));
  return { actions, view, html, toast, logic };
}

describe("automation dialog and cards", () => {
  it("gives a bot from a template full access, unless the person chose something else", () => {
    const { view } = screen();
    view().newJob();
    view().pickTemplate(input("repair"));
    expect(view().draft).toMatchObject({ avatar: "bot-fix", permissions: { mode: "yolo", allowedTools: [] } });
    view().newJob();
    view().pickMode(input("read"));
    view().pickTemplate(input("repair"));
    expect(view().draft.permissions.mode).toBe("read");
    // A saved bot keeps what it has.
    view().bots[0].edit();
    view().pickTemplate(input("repair"));
    expect(view().draft.permissions.mode).toBe("read");
    // The choice belongs to that form, not to the next one.
    view().newJob();
    view().pickTemplate(input("repair"));
    expect(view().draft.permissions.mode).toBe("yolo");
  });

  it("starts a new automation with full access, and keeps what the person chose", async () => {
    const { actions, view, logic } = screen(false, "pl", { hosts: ["reports"] });
    Object.assign(logic.props, { page: "jobs" });
    const fill = () => { view().newJob(); view().typeName(input("Raport")); view().typePrompt(input("Podsumuj")); };
    const saved = async () => { await view().saveJob(); return actions.save.mock.lastCall![0].permissions; };
    fill();
    expect(await saved()).toEqual({ mode: "yolo", allowedTools: [] });
    for (const mode of ["ask", "read"]) {
      fill(); view().pickMode(input(mode));
      expect((await saved()).mode).toBe(mode);
    }
    // A server only reads. Back on this computer that rule is gone.
    fill(); view().pickHost(input("reports"));
    expect(view().draft.permissions.mode).toBe("read");
    view().pickHost(input("local"));
    expect(view().draft.permissions.mode).toBe("yolo");
    // A chosen one does not grow by that.
    fill(); view().pickMode(input("ask")); view().pickHost(input("reports")); view().pickHost(input("local"));
    expect(view().draft.permissions.mode).not.toBe("yolo");
  });

  it("requires a configured email channel and an explicit per-bot recipient", async () => {
    const h = screen(false, "pl", { smtpReady: true, grokReady: true });
    h.view().newJob(); h.view().typeName(input("Raport")); h.view().typePrompt(input("Podsumuj wynik"));
    h.view().channels.find((c) => c.id === "email")!.toggle();
    await h.view().saveJob(); expect(h.actions.save).not.toHaveBeenCalled();
    h.view().typeEmail(input("owner@example.test"));
    h.view().toggleReview();
    expect(h.html()).toContain("zezwalasz na wysyłanie wyników");
    await h.view().saveJob();
    expect(h.actions.save).toHaveBeenCalledWith(expect.objectContaining({
      // No phone is paired here, so "phonePush" of a new bot is not kept.
      emailTo: "owner@example.test", reviewWithGrok: true, replies: ["inApp", "notification", "email"],
    }), undefined);
    const missing = screen();
    missing.view().newJob(); missing.view().typeName(input("Raport")); missing.view().typePrompt(input("Podsumuj"));
    missing.view().channels.find((c) => c.id === "email")!.toggle(); missing.view().typeEmail(input("owner@example.test"));
    await missing.view().saveJob(); expect(missing.actions.save).not.toHaveBeenCalled();
  });

  it("locks a selected saved SSH host to a separately approved read-only report", async () => {
    const h = screen(false, "pl", { hosts: ["reports"] });
    h.view().newJob(); h.view().typeName(input("Raport")); h.view().typePrompt(input("Podsumuj"));
    h.view().pickHost(input("reports")); h.view().pickProject(input("/srv/project"));
    expect(h.view().draft.permissions).toEqual({ mode: "read", allowedTools: [] });
    expect(h.view().draft.kind).toBe("manual");
    await h.view().saveJob(); expect(h.actions.save).not.toHaveBeenCalled();
    h.view().toggleRemote();
    await h.view().saveJob();
    expect(h.actions.save).toHaveBeenCalledWith(expect.objectContaining({
      host: "reports", remoteReport: true, permissions: { mode: "read", allowedTools: [] },
    }), undefined);
    h.view().newJob(); h.view().typeName(input("Raport")); h.view().typePrompt(input("Podsumuj"));
    h.view().pickHost(input("not-saved")); h.view().pickProject(input("/srv/project")); h.view().toggleRemote();
    await h.view().saveJob(); expect(h.actions.save).toHaveBeenCalledTimes(1);
  });

  it("explains that the fixed remote report covers index and working-tree changes", () => {
    const h = screen(false, "pl", { hosts: ["reports"] });
    h.view().newJob();
    h.view().pickHost(input("reports"));
    expect(h.html()).toContain("zmiany w indeksie i w drzewie roboczym");
    expect(h.html()).toContain("(indeks i drzewo robocze) i ostatnich 10 commitów");
    const en = screen(false, "en", { hosts: ["reports"] });
    en.view().newJob(); en.view().pickHost(input("reports"));
    expect(en.html()).toContain("index and working-tree changes");
  });

  it("clears the Grok option when the owner changes the executor", () => {
    const h = screen(false, "en", { grokReady: true });
    h.view().newJob(); h.view().toggleReview();
    expect(h.html()).toContain("execution and review");
    h.view().pickAgent(input("codex"));
    expect(h.view().draft.reviewWithGrok).toBe(false);
    expect(h.view().reviewDisabled).toBe(true);
  });

  it("fills the dialog from the supplied template and saves changes to the chosen channels", async () => {
    const { actions, view, html } = screen(true);
    view().newJob();
    view().pickTemplate(input("repair"));
    expect(html()).toContain("Napraw");
    expect(html()).toContain("Ścieżka webhooka");
    view().typeLimit(input("4"));
    view().channels.find((c) => c.id === "inApp")!.toggle();
    view().channels.find((c) => c.id === "phonePush")!.toggle();
    await view().saveJob();
    expect(actions.save).toHaveBeenCalledWith({
      ...repair.spec, dailyLimit: 4, projectPath: "work/project", replies: ["notification", "phonePush"], permissions: { mode: "yolo", allowedTools: [] },
    }, undefined);
    expect(view().showBots).toBe(true);
    await view().bots[0].copyWebhook();
    expect(actions.copyWebhook).toHaveBeenCalledWith("b");
  });

  it("disables unpaired phone delivery with a reason and offers only supported agents", () => {
    const { view, html } = screen(false, "en");
    view().newJob();
    expect(view().channels.find((c) => c.id === "phonePush")).toMatchObject({ checked: false, disabled: true });
    expect(view().agents.map((a) => a.id)).toEqual(["auto", "agy", "claude", "codex", "gemini", "opencode", "mistral-vibe"]);
    expect(html()).toContain("Bots");
    expect(html()).toContain("Pair your phone");
    expect(html()).not.toContain("Slack");
    expect(html()).not.toContain("Telegram");
    expect(html()).not.toContain("coming soon");
    expect(view().channels.find((c) => c.id === "email")).toBeDefined();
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
