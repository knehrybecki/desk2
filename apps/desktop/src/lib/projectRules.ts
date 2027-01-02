import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";

export type RuleKind = "file" | "command";

export interface ProjectRule {
  id: string;
  name: string;
  kind: RuleKind;
  patterns: string[];
  exceptions: string[];
  enabled: boolean;
  by: string;
  createdAtMs: number;
  hits: number;
}

export interface ProjectRuleProposal {
  id: string;
  name: string;
  kind: RuleKind;
  patterns: string[];
  exceptions: string[];
  reason: string;
  by: string;
  source: string;
  createdAtMs: number;
}

export interface ProjectRulesView {
  project: string;
  rules: ProjectRule[];
  pending: ProjectRuleProposal[];
}

export interface PostTurnViolation {
  ruleId: string;
  ruleName: string;
  files: string[];
  sharedFolder: boolean;
}

export interface ParsedRuleDraft {
  empty?: boolean;
  error?: string;
  kind?: RuleKind;
  patterns?: string[];
  exceptions?: string[];
}

export function parseRuleDraft(text: string): ParsedRuleDraft {
  const t = text.trim();
  if (!t) return { empty: true };
  if (/rm\s+-rf\s+\//i.test(t) || /eval\(/i.test(t)) {
    return { error: "Własny skrypt lub niebezpieczny wzorzec wymaga ręcznego wpisania w trybie zaawansowanym." };
  }
  const low = t.toLowerCase();
  if (low.includes("force") || low.includes("push") || low.includes("reset") || low.includes("drop")) {
    return {
      kind: "command",
      patterns: low.includes("reset") ? ["git reset --hard"] : ["git push --force", "git push -f"],
      exceptions: [],
    };
  }
  return {
    kind: "file",
    patterns: low.includes("migrac")
      ? ["migrations/**", "db/migrations/**"]
      : low.includes("env")
      ? [".env", ".env.*"]
      : ["src/protected/**"],
    exceptions: low.includes("readme") ? ["!migrations/README.md"] : low.includes("example") ? ["!.env.example"] : [],
  };
}

export const RULES_EVENT = "project-rules://changed";
export const RULES_VIOLATION_EVENT = "project-rules://violation";

export function useProjectRules(root: string | null | undefined, enabled = true) {
  const [view, setView] = useState<ProjectRulesView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!root || !enabled || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    try {
      const next = await invoke<ProjectRulesView>("project_rules_view", { folder: root });
      setView(next);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [root, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!root || !enabled || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    listen(RULES_EVENT, () => {
      if (alive) void refresh();
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [root, enabled, refresh]);

  const save = useCallback(
    async (draft: { id?: string; name: string; kind: RuleKind; patterns: string[]; exceptions: string[] }) => {
      if (!root) return;
      const next = await invoke<ProjectRulesView>("project_rules_save", { folder: root, draft });
      setView(next);
    },
    [root],
  );

  const toggle = useCallback(
    async (id: string, on: boolean) => {
      if (!root) return;
      const next = await invoke<ProjectRulesView>("project_rules_toggle", { folder: root, id, enabled: on });
      setView(next);
    },
    [root],
  );

  const remove = useCallback(
    async (id: string) => {
      if (!root) return;
      const next = await invoke<ProjectRulesView>("project_rules_remove", { folder: root, id });
      setView(next);
    },
    [root],
  );

  const approve = useCallback(
    async (id: string) => {
      if (!root) return;
      const next = await invoke<ProjectRulesView>("project_rules_approve", { folder: root, id });
      setView(next);
    },
    [root],
  );

  const reject = useCallback(
    async (id: string) => {
      if (!root) return;
      const next = await invoke<ProjectRulesView>("project_rules_reject", { folder: root, id });
      setView(next);
    },
    [root],
  );

  return { view, error, refresh, save, toggle, remove, approve, reject };
}
