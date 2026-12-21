import { describe, expect, it } from "vitest";
import {
  addManagerTask,
  createEmptyPlan,
  managerWorkflow,
  managerWorkflowSafe,
  removeManagerTask,
  renameManagerPlan,
  slugifyTaskId,
  updateManagerTask,
} from "./managerModel";

describe("managerModel visual editing helpers", () => {
  it("slugifies Polish titles into valid unique task ids", () => {
    expect(slugifyTaskId("Dodaj logowanie OAuth")).toBe("dodaj-logowanie-oauth");
    expect(slugifyTaskId("Żółć i gęślą jaźń")).toBe("zolc-i-gesla-jazn");
    expect(slugifyTaskId("123 test")).toBe("krok-123-test");
    expect(slugifyTaskId("Testy", ["testy", "testy-2"])).toBe("testy-3");
  });

  it("creates, edits, renames, adds and removes tasks while preserving safe workflow invariants", () => {
    let plan = createEmptyPlan("Logowanie OAuth");
    expect(plan.tasks).toHaveLength(1);

    plan = addManagerTask(plan, {
      title: "Napisz testy jednostkowe",
      description: "Pokryj błędny token i odświeżanie.",
      doneWhen: ["pnpm test przechodzi"],
    });
    expect(plan.tasks).toHaveLength(2);
    expect(plan.tasks[1].id).toBe("napisz-testy-jednostkowe");

    plan = updateManagerTask(plan, "krok-1", {
      title: "Endpoint OAuth",
      description: "Obsłuż callback Google.",
      doneWhen: ["Endpoint zwraca sesję", ""],
    });
    expect(plan.tasks[0].title).toBe("Endpoint OAuth");
    expect(plan.tasks[0].doneWhen).toEqual(["Endpoint zwraca sesję"]);

    plan = renameManagerPlan(plan, "Autoryzacja OAuth");
    expect(plan.title).toBe("Autoryzacja OAuth");

    const wf = managerWorkflow(plan, "manager-test-1", "/work/demo");
    expect(managerWorkflowSafe(wf)).toBe(true);

    plan = removeManagerTask(plan, "krok-1");
    expect(plan.tasks).toHaveLength(1);
    expect(() => removeManagerTask(plan, plan.tasks[0].id)).toThrow();
  });
});
