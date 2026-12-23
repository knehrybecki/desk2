import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeTr } from "@/i18n/tpl";
import {
  CPU_PARTS, FAN_PRESETS, MODES, actionText, addStep, colorsOf, heatOf, levelOf, placeMarks, stairs, stateLines, stepsProblem, thermalNews, withColor,
  type ThermalStatus,
} from "./thermal";

const tr = (text: string) => text;
const steps = [{ celsius: 60, percent: 60 }, { celsius: 70, percent: 80 }, { celsius: 85, percent: 100 }];
const cool: ThermalStatus = {
  celsius: 50, limit: 80, fanSteps: steps, fanStep: null, fanMargin: 5, slowed: false, processes: 0, cannotSlow: null,
  fans: { percent: null, rpm: 2300, maxRpm: 6800, problem: null }, emergency: 95, halted: false, frozen: 0, jobs: 0, hottest: 62, cores: 62,
  haltedBy: null, sees: "cores", standby: false,
};
const hot: ThermalStatus = { ...cool, celsius: 83, slowed: true, processes: 6, fanStep: 1, fans: { percent: 80, rpm: 5400, maxRpm: 6800, problem: null } };
const halted: ThermalStatus = { ...cool, celsius: 90, hottest: 96, halted: true, frozen: 12, haltedBy: "temperature" };

describe("what Desk says about the heat", () => {
  it("shows in the bar only what it is doing", () => {
    expect(actionText(cool, tr)).toBe("");
    expect(actionText(hot, tr)).toBe("wiatraki 80% · zwalniam: 6");
    expect(actionText(halted, tr)).toBe("zatrzymane: 12");
  });

  it("explains the limits, the fan step and the stop", () => {
    expect(stateLines(cool, tr)).toEqual([
      "Od 80°C Desk zwalnia programy w sesjach.", "Od 60°C wiatraki ruszają na 60%.",
      "Od 95°C Desk awaryjnie zatrzyma pracę w sesjach. Najgorętszy czujnik ma 62°C.",
    ]);
    expect(stateLines(hot, tr).slice(0, 3)).toEqual([
      "Desk zwalnia programy w sesjach (6), aż procesor spadnie do 73°C.", "Wiatraki: stopień 2 z 3, 80% (≈ 5440 obr./min).", "Szybciej od 85°C: 100%.",
    ]);
    expect(stateLines(halted, tr)[0]).toContain("Wznowisz ją od 90°C");
    expect(stateLines({ ...cool, standby: true }, tr)).toEqual([expect.stringContaining("klasyczny Desk")]);
    expect(stateLines({ ...cool, limit: 0, fanSteps: [], emergency: 0 }, tr)).toEqual([expect.stringContaining("nic nie robi")]);
  });

  it("announces a change once, the stop before everything else", () => {
    expect(thermalNews(cool, cool, tr)).toBeNull();
    expect(thermalNews(cool, hot, tr)).toContain("zwalnia programy");
    expect(thermalNews(hot, { ...hot, celsius: 84, processes: 9 }, tr)).toBeNull();
    expect(thermalNews(hot, { ...halted, slowed: true, processes: 6 }, tr)).toContain("96°C. Desk awaryjnie");
    expect(thermalNews(halted, cool, tr)).toContain("wznowione");
    expect(thermalNews(hot, cool, tr)).toContain("ostygł");
    // Turned off in Options, or handed to the classic Desk: nothing has cooled down.
    expect(thermalNews(hot, { ...cool, limit: 0 }, tr)).toBeNull();
    expect(thermalNews(hot, { ...cool, standby: true }, tr)).toBeNull();
  });
});

describe("the temperature settings", () => {
  it("colour by the lowest limit until the owner picks", () => {
    const heat = heatOf({ thermalMode: "together", thermalLimit: 80, fanSteps: steps } as never);
    expect(colorsOf(heat)).toEqual({ warm: 50, hot: 60 });
    expect(colorsOf({ ...heat, mode: "slow" })).toEqual({ warm: 70, hot: 80 });
    expect(colorsOf({ ...heat, colors: { warm: 55, hot: 75 } })).toEqual({ warm: 55, hot: 75 });
    expect([54, 55, 75].map((c) => levelOf(c, { warm: 55, hot: 75 }))).toEqual(["", "warm", "hot"]);
    expect(withColor({ warm: 55, hot: 75 }, "warm", 80)).toEqual({ warm: 80, hot: 80 });
    expect(withColor({ warm: 55, hot: 75 }, "hot", 50)).toEqual({ warm: 50, hot: 50 });
  });

  it("refuse steps that fall or repeat", () => {
    expect(stepsProblem(steps)).toBeNull();
    for (const { steps } of FAN_PRESETS) expect(stepsProblem(steps)).toBeNull();
    expect(stepsProblem([{ celsius: 49, percent: 60 }])).toContain("50 do 100");
    expect(stepsProblem([steps[1], steps[0]])).toContain("rosnąć");
    expect(stepsProblem([{ celsius: 60, percent: 80 }, { celsius: 70, percent: 60 }])).toContain("wolniej");
    expect(addStep(steps)).toEqual([...steps, { celsius: 91, percent: 100 }]);
    expect(addStep([...steps, { celsius: 91, percent: 100 }])).toBeNull();
    expect(addStep([{ celsius: 100, percent: 100 }])).toBeNull();
  });

  it("draw the way down lower than the way up, but never under the first limit", () => {
    const xs = (path: string) => [...path.matchAll(/H ([\d.]+)/g)].map((m) => Number(m[1]));
    const [up, down] = [stairs(steps, 0, (p) => p), stairs(steps, 5, (p) => p)].map(xs);
    expect(down[0]).toBeLessThan(up[0]);
    expect(down[2]).toBe(up[2]);
    expect(xs(stairs(steps, 15, (p) => p))[0]).toBeCloseTo(Number(stairs(steps, 0, (p) => p).split(" ")[1]));
  });

  it("keep chart labels that would touch in separate rows", () => {
    const marks = placeMarks([{ kind: "now", celsius: 79, text: "teraz 79°" }, { kind: "slow", celsius: 80, text: "zwalnianie 80°" }, { kind: "stop", celsius: 50, text: "zatrzymanie 50°" }]);
    expect(marks.map((m) => [m.kind, m.row])).toEqual([["stop", 0], ["now", 0], ["slow", 1]]);
  });
});

it("every text has an English version", () => {
  const en = makeTr("en");
  const sources = ["lib/thermal.ts", "components/HeatSettings.tsx", "components/CpuPanel.tsx", "components/thermalStatus.tsx"]
    .map((file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).join("\n");
  const used = [...sources.matchAll(/\b(?:tr|say)\(\s*"((?:[^"\\]|\\.)+)"/g)].map((m) => m[1]);
  const listed = [...CPU_PARTS, ...MODES].map((x) => x.label).concat(FAN_PRESETS.map((p) => p.name));
  expect(used.length).toBeGreaterThan(50);
  expect([...used, ...listed].filter((text) => en(text) === text && text !== "System" && text !== "auto (macOS)")).toEqual([]);
});
