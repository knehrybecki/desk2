// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type { DiscoveredModel } from "@/lib/chatChoices";
import * as modelBenchmarks from "@/lib/modelBenchmarks";
import { ModelPicker } from "./ModelPicker";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ModelPicker (Auto, Kierownik, installed brand rail, Claude profiles, Tryb wytrwały)", () => {
  let host: HTMLDivElement;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement("div");
    document.body.appendChild(host);
    vi.spyOn(api, "listAgents").mockResolvedValue([
      { id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
      { id: "codex", name: "Codex", command: "codex", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
      { id: "gemini", name: "Antigravity", command: "agy", installed: true, installable: false, builtin: true, acp: true, installHint: "" },
      { id: "opencode", name: "OpenCode", command: "opencode", installed: false, installable: true, builtin: true, acp: true, installHint: "" },
    ]);
    vi.spyOn(api, "accountsList").mockResolvedValue([
      { id: "claude-default", agent: "claude", name: "Domyślne", dir: "/Users/test/.claude", builtin: true, isDefault: true },
      { id: "claude-firma2", agent: "claude", name: "Firma 2", dir: "/Users/test/.claude-firma2", builtin: false, isDefault: false },
    ]);
    vi.spyOn(api, "usage").mockResolvedValue([
      { agent: "claude", windows: [{ label: "7d", usedPercent: 100, resetsAt: 1_900_000_000 }] },
      { agent: "codex", windows: [{ label: "5h", usedPercent: 10, resetsAt: 1_900_000_000 }] },
    ]);
    vi.spyOn(api, "accountsUsage").mockResolvedValue([
      { accountId: "claude-default", agent: "claude", windows: [{ label: "7d", usedPercent: 100, resetsAt: 1_900_000_000 }] },
      { accountId: "claude-firma2", agent: "claude", windows: [{ label: "7d", usedPercent: 12, resetsAt: 1_900_000_000 }] },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    host.remove();
  });

  it("shows Auto and Kierownik at the top, only installed brand logos on the left rail, Claude profile switcher, and Tryb wytrwały add-on", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onPick = vi.fn();
    const onAccountChange = vi.fn();
    const onToggleManager = vi.fn();
    const onTogglePersistent = vi.fn();
    const onClose = vi.fn();
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <ModelPicker
            cwd="/project"
            account="claude-firma2"
            onPick={onPick}
            onAccountChange={onAccountChange}
            onToggleManager={onToggleManager}
            onTogglePersistent={onTogglePersistent}
            onToggleFast={vi.fn()}
            onToggleUltracode={vi.fn()}
            onClose={onClose}
          />
        </QueryClientProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(host.querySelectorAll(".model-profile-pill").length).toBe(2);
      const brands = [...host.querySelectorAll<HTMLButtonElement>(".model-provider-icon")]
        .map((b) => b.querySelector("[data-av-brand]")?.getAttribute("data-av-brand"));
      expect(brands).toEqual(["claude", "codex", "antigravity"]);
    });

    // Top modes: Auto & Kierownik
    const topModes = [...host.querySelectorAll(".model-top-mode")].map((el) => el.textContent ?? "");
    expect(topModes.some((t) => t.includes("Auto"))).toBe(true);
    expect(topModes.some((t) => t.includes("Kierownik"))).toBe(true);

    // Left rail: ONLY installed agents (claude, codex, antigravity), NO uninstalled opencode, NO generic "all"
    const railButtons = [...host.querySelectorAll<HTMLButtonElement>(".model-provider-icon")];
    expect(railButtons).toHaveLength(3);

    // Claude profile selector visible with both accounts; Firma 2 active -> Claude models unlocked (not disabled)
    const profiles = [...host.querySelectorAll<HTMLButtonElement>(".model-profile-pill")];
    expect(profiles[0].textContent).toContain("Domyślne");
    expect(profiles[1].textContent).toContain("Firma 2");
    const opusBtn = [...host.querySelectorAll<HTMLButtonElement>(".model-row")].find((b) => b.textContent?.includes("Opus 5.6"));
    expect(opusBtn).toBeDefined();
    expect(opusBtn?.disabled).toBe(false);

    // Clicking Domyślne calls onAccountChange("claude-default")
    await act(async () => {
      profiles[0].click();
    });
    expect(onAccountChange).toHaveBeenCalledWith("claude-default");

    // Clicking Kierownik toggles manager mode
    const mgrBtn = [...host.querySelectorAll<HTMLButtonElement>(".model-top-mode")].find((b) => b.textContent?.includes("Kierownik"))!;
    await act(async () => {
      mgrBtn.click();
    });
    expect(onToggleManager).toHaveBeenCalledTimes(1);

    // Tryb wytrwały cross-model add-on button present and triggers toggle
    const pmBtn = host.querySelector<HTMLButtonElement>(".model-addon-btn");
    expect(pmBtn?.textContent).toContain("Tryb wytrwały");
    await act(async () => {
      pmBtn!.click();
    });
    expect(onTogglePersistent).toHaveBeenCalledTimes(1);

    // Switching to Antigravity rail and picking fallback passes id: "" (default ACP model, never bogus "default")
    await act(async () => {
      railButtons[2].click();
    });
    const agyRow = host.querySelector<HTMLButtonElement>(".model-row");
    expect(agyRow?.textContent).toContain("Antigravity (domyślny)");
    await act(async () => {
      agyRow!.click();
    });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ agent: "gemini", id: "", program: "agy" }));

    await act(async () => {
      root.unmount();
    });
  });

  it("offers an installed agent whose chat has all the permission modes, and no other ACP agent", async () => {
    vi.mocked(api.listAgents).mockResolvedValue([
      { id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
      { id: "goose", name: "Goose", command: "goose", installed: true, installable: false, builtin: true, acp: true, acpModes: false, installHint: "" },
      { id: "mistral-vibe", name: "Mistral Vibe", command: "vibe", installed: true, installable: false, builtin: true, acp: true, acpModes: true, installHint: "" },
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onPick = vi.fn();
    const root = createRoot(host);
    const show = (known: DiscoveredModel[]) => act(async () => {
      root.render(<QueryClientProvider client={qc}><ModelPicker cwd="/project" known={known} onPick={onPick} onClose={vi.fn()} /></QueryClientProvider>);
    });
    const rail = () => [...host.querySelectorAll<HTMLButtonElement>(".model-provider-icon")];
    const row = () => host.querySelector<HTMLButtonElement>(".model-row")!;
    await show([]);
    await vi.waitFor(() => expect(rail().map((b) => b.getAttribute("aria-label"))).toEqual(["Claude Code", "Mistral Vibe"]));
    expect(rail()[1].querySelector("[data-av-brand]")?.getAttribute("data-av-brand")).toBe("mistral");

    // Its models are not read yet, or could not be: it still starts on its own default one.
    await act(async () => rail()[1].click());
    expect(row().textContent).toContain("Model domyślny");
    await act(async () => row().click());
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "mistral-vibe", id: "", effort: null }));

    await show([{ agent: "mistral-vibe", id: "spark", name: "Spark", efforts: ["low", "high"] }]);
    expect(host.querySelectorAll(".model-row")).toHaveLength(1);
    await act(async () => row().click());
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "mistral-vibe", id: "spark", effort: "high" }));
    await act(async () => root.unmount());
  });

  it("displays Artificial Analysis IQ & cost/task pills, sorts models, persists sort mode, and supports force refresh", async () => {
    const fetchSpy = vi.spyOn(modelBenchmarks, "fetchModelBenchmarks").mockResolvedValue({
      source: modelBenchmarks.MODEL_BENCHMARKS_SOURCE,
      fetchedAtMs: Date.now() - 2 * 3_600_000,
      stale: false,
      models: [
        {
          slug: "gpt-6-3-astra-high",
          releaseSlug: "gpt-6-3-astra",
          releaseName: "GPT-6.3-Astra",
          name: "GPT-6.3-Astra (High)",
          shortName: "GPT-6.3-Astra (high)",
          creator: "OpenAI",
          intelligenceIndex: 62.1,
          costPerTaskUsd: 1.58,
          price1mInput: 2.5,
          price1mOutput: 15,
          contextWindowTokens: 400_000,
        },
        {
          slug: "gpt-6-1-terra-high",
          releaseSlug: "gpt-6-1-terra",
          releaseName: "GPT-6.1 Terra",
          name: "GPT-6.1 Terra (High)",
          shortName: "GPT-6.1 Terra (high)",
          creator: "OpenAI",
          intelligenceIndex: 55.4,
          costPerTaskUsd: 0.58,
          price1mInput: 1.75,
          price1mOutput: 10.5,
          contextWindowTokens: 400_000,
        },
        {
          slug: "gpt-6-2-sol-high",
          releaseSlug: "gpt-6-2-sol",
          releaseName: "GPT-6.2-Sol",
          name: "GPT-6.2-Sol (High)",
          shortName: "GPT-6.2-Sol (high)",
          creator: "OpenAI",
          intelligenceIndex: 58.6,
          costPerTaskUsd: 0.24,
          price1mInput: 1.0,
          price1mOutput: 6.0,
          contextWindowTokens: 400_000,
        },
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <ModelPicker
            cwd="/project"
            agent="codex"
            onPick={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(host.querySelectorAll(".model-metric--iq").length).toBe(3);
    });

    const rowTitles = () =>
      [...host.querySelectorAll<HTMLButtonElement>(".model-row .choice-title")].map((el) => el.textContent);

    // Default provider order: Astra, Terra, Sol
    expect(rowTitles()).toEqual(["GPT-6.3-Astra", "GPT-6.1 Terra", "GPT-6.2-Sol"]);

    // Verify metric pill formatting
    const firstMetrics = host.querySelector(".model-row .model-metrics")?.textContent ?? "";
    expect(firstMetrics).toContain("IQ 62");
    expect(firstMetrics).toContain("$1.58/task");

    // Sort by Inteligencja ↓: Astra (62.1) > Sol (58.6) > Terra (55.4)
    const sortBtns = [...host.querySelectorAll<HTMLButtonElement>(".model-sort-pill")];
    const iqBtn = sortBtns.find((b) => b.textContent?.includes("Inteligencja"))!;
    await act(async () => {
      iqBtn.click();
    });
    expect(rowTitles()).toEqual(["GPT-6.3-Astra", "GPT-6.2-Sol", "GPT-6.1 Terra"]);
    expect(localStorage.getItem(modelBenchmarks.MODEL_SORT_STORAGE_KEY)).toBe("intelligence");

    // Sort by Cena ↑: Sol ($0.24) < Terra ($0.58) < Astra ($1.58)
    const costBtn = sortBtns.find((b) => b.textContent?.includes("Cena"))!;
    await act(async () => {
      costBtn.click();
    });
    expect(rowTitles()).toEqual(["GPT-6.2-Sol", "GPT-6.1 Terra", "GPT-6.3-Astra"]);
    expect(localStorage.getItem(modelBenchmarks.MODEL_SORT_STORAGE_KEY)).toBe("cost");

    // Sort by Opłacalność: Sol (58.6/0.24=244) > Terra (55.4/0.58=95.5) > Astra (62.1/1.58=39.3)
    const valueBtn = sortBtns.find((b) => b.textContent?.includes("Opłacalność"))!;
    await act(async () => {
      valueBtn.click();
    });
    expect(rowTitles()).toEqual(["GPT-6.2-Sol", "GPT-6.1 Terra", "GPT-6.3-Astra"]);
    expect(localStorage.getItem(modelBenchmarks.MODEL_SORT_STORAGE_KEY)).toBe("value");

    // Freshness badge + force-refresh button calls fetchModelBenchmarks(true)
    expect(host.querySelector(".model-bench-tag")?.textContent).toBe("AA · 2h");
    const refreshBtn = host.querySelector<HTMLButtonElement>(".model-bench-refresh")!;
    await act(async () => {
      refreshBtn.click();
    });
    expect(fetchSpy).toHaveBeenCalledWith(true);

    await act(async () => {
      root.unmount();
    });
  });

  it("the effort slider never changes the model: not to a row the pointer passed over, nor to the first row", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const row = (name: string) => [...host.querySelectorAll<HTMLButtonElement>(".model-row")].find((b) => b.textContent?.includes(name))!;
    const slide = async (id: string) => {
      const onEffortChange = vi.fn();
      const root = createRoot(host);
      await act(async () => {
        root.render(
          <QueryClientProvider client={qc}>
            <ModelPicker
              cwd="/project"
              agent="claude"
              selected={{ agent: "claude", id, name: "Opus 5.6", efforts: [], effort: "high" }}
              onPick={vi.fn()}
              onEffortChange={onEffortChange}
              onClose={vi.fn()}
            />
          </QueryClientProvider>,
        );
      });
      await vi.waitFor(() => expect(row("Sonnet 5.6")).toBeDefined());
      await act(async () => {
        row("Sonnet 5.6").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "0");
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => root.unmount());
      return onEffortChange.mock.calls;
    };

    expect(await slide("opus")).toEqual([["low", expect.objectContaining({ agent: "claude", id: "opus" })]]);
    // A full model id that the list does not show.
    expect(await slide("claude-opus-5-6")).toEqual([["low", undefined]]);
  });

  it("shows the effort slider for Antigravity models with discovered efforts and hides it for orchestrators without efforts", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const known = [
      { agent: "gemini" as const, program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["low", "medium", "high", "xhigh"] },
      { agent: "gemini" as const, program: "agy", id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", efforts: [] },
    ];
    const onEffortChange = vi.fn();
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <ModelPicker
            cwd="/project"
            agent="gemini"
            known={known}
            selected={{ agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: [], effort: null }}
            onPick={vi.fn()}
            onEffortChange={onEffortChange}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });

    const slider = host.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider).not.toBeNull();
    expect(slider!.max).toBe("3");

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider!, "1");
      slider!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEffortChange).toHaveBeenCalledWith(
      "medium",
      expect.objectContaining({ agent: "gemini", id: "gemini-4-neon", program: "agy", efforts: ["low", "medium", "high", "xhigh"] }),
    );

    // Orchestrator model with no efforts hides the slider.
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <ModelPicker
            cwd="/project"
            agent="gemini"
            known={known}
            selected={{ agent: "gemini", program: "agy", id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", efforts: [], effort: null }}
            onPick={vi.fn()}
            onEffortChange={onEffortChange}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
    });
    expect(host.querySelector('input[type="range"]')).toBeNull();

    await act(async () => root.unmount());
  });

  it("stages Claude profile clicks while another provider is active instead of mutating the current thread", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onPick = vi.fn();
    const onAccountChange = vi.fn();
    const onClose = vi.fn();
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <ModelPicker
            cwd="/project"
            selected={{ agent: "gemini", program: "agy", id: "gemini-4-neon", name: "Gemini Neon", efforts: ["high"], effort: "high" }}
            onPick={onPick}
            onAccountChange={onAccountChange}
            onClose={onClose}
          />
        </QueryClientProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(host.querySelectorAll(".model-provider-icon").length).toBe(3);
    });

    // Switch the left rail to Claude while the thread itself is still Antigravity (Gemini Neon).
    const railButtons = [...host.querySelectorAll<HTMLButtonElement>(".model-provider-icon")];
    await act(async () => {
      railButtons[0].click();
    });

    await vi.waitFor(() => {
      expect(host.querySelectorAll(".model-profile-pill").length).toBe(2);
    });

    // Clicking "Firma 2" previews that profile locally without calling onAccountChange on the Antigravity thread.
    const profiles = [...host.querySelectorAll<HTMLButtonElement>(".model-profile-pill")];
    await act(async () => {
      profiles[1].click();
    });
    expect(onAccountChange).not.toHaveBeenCalled();

    // Picking a Claude model passes the staged Claude account atomically with the model.
    const opusBtn = [...host.querySelectorAll<HTMLButtonElement>(".model-row")].find((b) => b.textContent?.includes("Opus 5.6"))!;
    expect(opusBtn.disabled).toBe(false);
    await act(async () => {
      opusBtn.click();
    });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ agent: "claude", id: "opus" }), "claude-firma2");
    expect(onAccountChange).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });
});
