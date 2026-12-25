import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseTemplate } from "@/dc/parse";
import { renderTemplate } from "@/dc/render";
import { makeTr } from "@/i18n/tpl";
import { SCREEN_ROUTE, screenFromPath } from "@/lib/nav";
import { OPTION_KEYS, comboSignature, defaultCombo } from "@/lib/keys";
import { botView, draftFromSpec, specFromDraft } from "./automationsModel";
import { Component } from "./dc/automations.logic";
import template from "./dc/automations.tpl.html?raw";

const input = (value: string) => ({ target: { value } });
function screen(lang: "pl" | "en" = "pl") {
  const actions = {
    runNow: vi.fn(), setPaused: vi.fn(), memory: vi.fn(async () => "Memory from disk"),
    saveMemory: vi.fn(), setPrompt: vi.fn(), copyWebhook: vi.fn(), save: vi.fn(),
    remove: vi.fn(), chooseProject: vi.fn(async () => "/fixture/project"), retry: vi.fn(),
  };
  const logic = new Component({
    page: "bots", actions, projects: [], bots: [], jobs: [], templates: [],
    templateError: false, paired: false, running: new Set(), toast: vi.fn(), tr: makeTr(lang),
  });
  const view = () => logic.renderVals();
  const html = () => renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(template), view(), makeTr(lang))));
  return { logic, actions, view, html };
}

describe("dedicated bot workspace", () => {
  it("has its own registered route, sidebar icon and non-conflicting shortcut", () => {
    expect(screenFromPath("/bots")).toBe("boty");
    expect(SCREEN_ROUTE).toMatchObject({ boty: "/bots" });
    const router = readFileSync(new URL("../router.tsx", import.meta.url), "utf8");
    expect(router).toContain("path: SCREEN_ROUTE.boty");
    expect(readFileSync(new URL("../components/Rail.tsx", import.meta.url), "utf8")).toMatch(/id: "boty", icon: I.IconBot/);
    expect(OPTION_KEYS.some(([id]) => id === "bots")).toBe(true);
    for (const mac of [true, false]) {
      const shortcuts = OPTION_KEYS.map(([id]) => comboSignature(defaultCombo(id, mac), mac)).filter(Boolean);
      expect(new Set(shortcuts).size).toBe(shortcuts.length);
    }
  });

  it("removes bot controls and bot queries from conversations", () => {
    const source = readFileSync(new URL("./rozmowa.tsx", import.meta.url), "utf8");
    const tpl = readFileSync(new URL("./dc/rozmowa.tpl.html", import.meta.url), "utf8");
    expect(source).not.toContain("automationsList");
    expect(tpl).not.toContain("newBot");
    expect(tpl).not.toContain("{{bots}}");
  });

  it("opens New bot directly and can choose a local folder even without registered projects", async () => {
    const { view, actions, html } = screen();
    expect(view().showBots).toBe(true);
    expect(html()).toContain("Nie masz jeszcze botów.");
    view().newJob();
    expect(view().title).toBe("Nowy bot");
    expect(view().manual).toBe(true);
    view().pickTemplate(input(""));
    expect(view().draft.permissions.mode).toBe("yolo");
    view().manualTrigger();
    view().typeName(input("Notes"));
    view().typePrompt(input("Summarize local notes"));
    await view().saveJob();
    expect(actions.save).not.toHaveBeenCalled();
    expect(html()).toContain("Wybierz folder projektu.");
    await view().chooseProject();
    expect(view().draft.project).toBe("/fixture/project");
    await view().saveJob();
    expect(actions.save).toHaveBeenCalledWith(expect.objectContaining({ name: "Notes", projectPath: "/fixture/project", triggers: [{ kind: "manual" }], permissions: { mode: "yolo", allowedTools: [] } }), undefined);
    expect(view().dialog).toBe(false);
    expect(view().showBots).toBe(true);
  });

  it("shows manual and scheduled bots, persistent run results, and delete confirmation", async () => {
    const { logic, actions, view, html } = screen();
    const spec = { ...specFromDraft(draftFromSpec("/fixture/project")), name: "Notes", prompt: "Read notes" };
    logic.props.bots = [botView({ ...spec, id: "manual", createdMs: 1, triggers: [{ kind: "manual" }] }, [{ id: "run", botId: "manual", trigger: "manual", startedMs: 1, endedMs: 2, status: "failed", summary: "Isolated failure" }], 3), botView({ ...spec, id: "schedule", createdMs: 1 }, [], 3)];
    expect(html()).toContain("Notes");
    expect(view().bots).toHaveLength(2);
    expect(view().bots[0].status).toBe("Gotowy");
    expect(view().bots[1].status).toBe("W kolejce");
    await view().bots[0].run();
    expect(actions.runNow).toHaveBeenCalledWith("manual");
    await view().bots[0].toggle();
    expect(actions.setPaused).toHaveBeenCalledWith("manual", true);
    view().bots[0].toggleHistory();
    expect(html()).toContain("Isolated failure");
    view().bots[0].history[0].openLog();
    expect(view().log?.result).toBe("Isolated failure");
    view().closeDialog();
    await view().bots[0].toggleMemory();
    expect(html()).toContain("Memory from disk");
    view().bots[0].cancel();
    view().bots[0].remove();
    expect(actions.remove).not.toHaveBeenCalled();
    expect(html()).toContain("Usunąć bota?");
    await view().confirmRemove();
    expect(actions.remove).toHaveBeenCalledWith("manual");
  });

  it("keeps drafts and displays errors instead of claiming a save or an empty list", async () => {
    const { logic, view, actions, html } = screen("en");
    logic.props.loadError = "Cannot read local store";
    expect(html()).toContain("Cannot read local store");
    expect(html()).not.toContain("No bots yet.");
    logic.props.loadError = "";
    expect(html()).toContain("No bots yet.");
    view().newJob();
    view().typeName(input("Notes"));
    view().typePrompt(input("Read notes"));
    await view().chooseProject();
    actions.save.mockRejectedValueOnce(new Error("Disk unavailable"));
    await view().saveJob();
    expect(view().dialog).toBe(true);
    expect(view().draft.name).toBe("Notes");
    expect(html()).toContain("Disk unavailable");
  });

  it("does not present an unreadable history as a bot that has never run", () => {
    const { logic, view, html } = screen();
    const spec = { ...specFromDraft(draftFromSpec("/fixture/project")), name: "Notes", prompt: "Read notes" };
    logic.props.bots = [botView({ ...spec, id: "manual", createdMs: 1 }, [], 3)];
    Object.assign(logic.props, { runErrors: { manual: "History unavailable" } });
    view().bots[0].toggleHistory();
    expect(html()).toContain("History unavailable");
    expect(html()).not.toContain("Jeszcze nie uruchamiany");
    expect(html()).not.toContain("Brak uruchomień. Możesz uruchomić bota teraz.");
  });

  it("does not submit twice and keeps the delete dialog on failure", async () => {
    const { logic, view, actions, html } = screen();
    view().newJob();
    view().typeName(input("Notes"));
    view().typePrompt(input("Read notes"));
    await view().chooseProject();
    let finish!: () => void;
    actions.save.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const saving = view().saveJob();
    view().closeDialog();
    await view().saveJob();
    expect(view().dialog).toBe(true);
    expect(actions.save).toHaveBeenCalledTimes(1);
    finish();
    await saving;
    const spec = { ...specFromDraft(draftFromSpec("/fixture/project")), name: "Notes", prompt: "Read notes" };
    logic.props.bots = [botView({ ...spec, id: "manual", createdMs: 1 }, [], 3)];
    view().bots[0].remove();
    actions.remove.mockRejectedValueOnce(new Error("Disk unavailable"));
    await view().confirmRemove();
    expect(view().deleting?.id).toBe("manual");
    expect(html()).toContain("Disk unavailable");
  });
});
