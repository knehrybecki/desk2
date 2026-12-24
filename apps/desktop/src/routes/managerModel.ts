import type { AccountUsage, BotSpec, Workflow, WorkflowListItem, WorkflowNode } from "../../../../packages/protocol/src/index";
// With the extension: scripts/check-manager.mjs loads this file in plain Node.
import { decidingWindows } from "../lib/limits.ts";

export type ManagerAgent = "auto" | "claude" | "codex";
const AGENTS: ManagerAgent[] = ["auto", "claude", "codex"];
export interface ManagerTask {
  id: string;
  title: string;
  description: string;
  doneWhen: string[];
  dependsOn: string[];
  agent: ManagerAgent;
  accountId: string;
}
export interface ManagerPlan { title: string; tasks: ManagerTask[] }
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const KIND = "desk-manager-plan";
const BOUNDS = "Pracuj wyłącznie w przydzielonym worktree. Nie czytaj poświadczeń ani plików .env. Nie zmieniaj zgód, konfiguracji bezpieczeństwa ani uprawnień agentów. Nie uruchamiaj aplikacji, nie instaluj, nie publikuj, nie wysyłaj zmian (push) i nie wdrażaj. Nie scalaj i nie rób commitów: Desk zapisze Twoje zmiany po turze i odda je do recenzji. Nie usuwaj istniejących zmian.";
const REVIEW = "Dla każdego kryterium napisz DONE / PARTIAL / MISSING, plik:linia i wynik testu. Oddziel wynik rzeczywiście sprawdzony od nieuruchomionego. Sam koniec tury nie oznacza odbioru zadania.";

export const DESK_PLAN = `# Plan Desku
## inventory | Audyt braków
Znajdź w kodzie TODO(backend) i teksty wkrótce. Przygotuj propozycję jednej małej poprawki, bez zmiany uprawnień i bez działań na usługach.
Gotowe, gdy:
- [ ] Każdy brak ma plik:linia i opis tego, czego użytkownik nie może zrobić.
- [ ] Wybrana poprawka ma test regresji i zakres do zaakceptowania przez człowieka.
## proposal | Propozycja poprawki
Zależy od: inventory
Wykonaj najmniejszą poprawkę z audytu w osobnym worktree. Wynik trafia do recenzji innego dostawcy i do bramki końcowej, nie do głównej gałęzi.
Gotowe, gdy:
- [ ] Poprawka ma test czerwony przed zmianą i zielony po zmianie.
- [ ] Raport zawiera diff, wyniki testów i ograniczenia.
- [ ] Nie wykonano instalacji, publikacji, scalenia ani zmiany zabezpieczeń.
`;

function validatePlan(plan: ManagerPlan): void {
  if (!plan || typeof plan.title !== "string" || !plan.title.trim() || plan.title.length > 200 ||
      !Array.isArray(plan.tasks) || plan.tasks.length < 1 || plan.tasks.length > 40) throw new Error("Plan wymaga nazwy i od 1 do 40 zadań.");
  const ids = new Set<string>();
  for (const task of plan.tasks) {
    if (!task || typeof task.id !== "string" || !ID.test(task.id) || ids.has(task.id)) throw new Error("Nieprawidłowy lub powtórzony identyfikator zadania.");
    ids.add(task.id);
    if (typeof task.title !== "string" || !task.title.trim() || task.title.length > 200 ||
        typeof task.description !== "string" || task.description.length > 4000) throw new Error("Nieprawidłowa nazwa lub opis zadania.");
    if (!Array.isArray(task.doneWhen) || task.doneWhen.length < 1 || task.doneWhen.length > 20 ||
        task.doneWhen.some(s => typeof s !== "string" || !s.trim() || s.length > 1000)) throw new Error('Każde zadanie wymaga listy "Gotowe, gdy".');
    if (!Array.isArray(task.dependsOn) || task.dependsOn.some(id => typeof id !== "string") ||
        new Set(task.dependsOn).size !== task.dependsOn.length) throw new Error("Nieprawidłowe zależności.");
    if (!AGENTS.includes(task.agent) || typeof task.accountId !== "string" || task.accountId.length > 200 || (task.agent === "auto" && task.accountId)) throw new Error("Ten wykonawca nie jest obsługiwany przez obecną wersję workflow.");
  }
  for (const task of plan.tasks) if (task.dependsOn.some(id => !ids.has(id))) throw new Error("Nieznane zadanie w zależnościach.");
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("Plan zawiera cykl zależności.");
    if (visited.has(id)) return;
    visiting.add(id);
    plan.tasks.find(t => t.id === id)!.dependsOn.forEach(visit);
    visiting.delete(id); visited.add(id);
  };
  plan.tasks.forEach(t => visit(t.id));
  if (JSON.stringify(plan).length > 12_000) throw new Error("Plan jest zbyt długi. Podziel go na mniejsze plany.");
}

/** Human-authored Markdown, never inferred tasks or hidden model calls. */
export function parseManagerPlan(source: string): ManagerPlan {
  if (source.length > 65_536) throw new Error("Plan jest zbyt długi.");
  const plan: ManagerPlan = { title: "", tasks: [] };
  let task: ManagerTask | undefined, criteria = false;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^## ([^|]+)\|(.+)$/.exec(line);
    if (heading) {
      task = { id: heading[1].trim(), title: heading[2].trim(), description: "", doneWhen: [], dependsOn: [], agent: "auto", accountId: "" };
      plan.tasks.push(task); criteria = false; continue;
    }
    if (line.startsWith("# ") && !task && !plan.title) { plan.title = line.slice(2).trim(); continue; }
    if (!task) throw new Error("Zacznij od nagłówka # Nazwa, a zadania od ## id | Tytuł.");
    if (line === "Gotowe, gdy:") { criteria = true; continue; }
    if (line.startsWith("Wykonawca:")) {
      const agent = line.slice("Wykonawca:".length).trim().toLowerCase() as ManagerAgent;
      if (!AGENTS.includes(agent)) throw new Error("Wykonawca to auto, claude albo codex.");
      task.agent = agent; continue;
    }
    if (line.startsWith("Zależy od:")) {
      task.dependsOn = line.slice("Zależy od:".length).split(",").map(s => s.trim()).filter(Boolean); continue;
    }
    if (criteria) {
      const match = /^- (?:\[[ xX]\] )?(.+)$/.exec(line);
      if (!match) throw new Error('Po "Gotowe, gdy:" użyj listy - [ ] kryterium.');
      task.doneWhen.push(match[1]);
    } else task.description += (task.description ? "\n" : "") + line;
  }
  validatePlan(plan);
  return plan;
}

function validProject(path: string): void {
  if (!path || !(/^(\/|[A-Za-z]:[\\/])/.test(path)) || /[\0\r\n]/.test(path) || /(^|[\\/])\.\.([\\/]|$)/.test(path)) throw new Error("Wybierz bezwzględną ścieżkę projektu.");
}

export function managerWorkflowPath(wf: Pick<Workflow, "id" | "projectPath">, taskId: string): string {
  const path = wf.projectPath.replace(/[\\/]+$/, "");
  return `${path}-worktrees/${wf.id}/task-${taskId}`;
}

/** Existing orchestrator owns persistence, worktree verification, pause and approval tokens. */
export function managerWorkflow(plan: ManagerPlan, id: string, projectPath: string): Workflow {
  validatePlan(plan); validProject(projectPath);
  if (!/^manager-[a-z0-9-]{1,60}$/.test(id)) throw new Error("Nieprawidłowy identyfikator workflow.");
  // Steps run without a per-step approval: starting the plan is the owner's decision, and the
  // engine hands a step over, sends review gaps back and gates the merge by itself.
  const node = (id: string, role: string, agent: ManagerAgent, mode: "worktree" | "read-only", task: string, accountId = "", reviews = ""): WorkflowNode => ({
    id, role, agent, accountId, mode, task, requireApproval: false, handover: true, reviews, status: "pending", summary: "",
  });
  const wf: Workflow = {
    id, name: plan.title, projectPath, edges: [],
    nodes: [node("manager-plan", "Plan kierownika", "auto", "read-only", JSON.stringify({
      kind: KIND, version: 1, plan, instructions: "Sprawdź zakres i kryteria poniższego planu. Niczego nie zmieniaj i nie uruchamiaj podagentów. Odpowiedz jednym zdaniem.",
    }))],
  };
  for (const task of plan.tasks) {
    const workerId = `task-${task.id}`, reviewId = `review-${task.id}`;
    const criteria = task.doneWhen.map((s, i) => `${i + 1}. ${s}`).join("\n");
    wf.nodes.push(node(workerId, task.title, task.agent, "worktree", `${BOUNDS}\n\n${task.title}\n${task.description}\n\nGotowe, gdy:\n${criteria}\n\n${REVIEW}`, task.accountId));
    // The engine runs the review on another provider than the one that wrote the task.
    wf.nodes.push(node(reviewId, `Recenzja: ${task.title}`, "auto", "read-only",
      `Tylko odczyt. Sprawdź pracę w folderze ${managerWorkflowPath(wf, task.id)}. Czytaj faktyczny diff (git diff, git status) i pliki, nie ufaj samemu podsumowaniu wykonawcy. Nie wykonuj poleceń zmieniających cokolwiek, nie uruchamiaj podagentów.\n\nGotowe, gdy:\n${criteria}\n\n${REVIEW}\nOcena każdego kryterium to osobna linia z jednym słowem DONE, PARTIAL albo MISSING. Kryteria z oceną PARTIAL lub MISSING wrócą do wykonawcy. Nie scalaj, nie instaluj, nie publikuj.`, "", workerId));
    wf.edges.push({ from: "manager-plan", to: workerId });
    for (const dependency of task.dependsOn) wf.edges.push({ from: `review-${dependency}`, to: workerId });
    wf.edges.push({ from: workerId, to: reviewId });
  }
  return wf;
}

export function readManagerPlan(wf: Workflow): ManagerPlan | null {
  if (!wf.id.startsWith("manager-")) return null;
  try {
    const meta = JSON.parse(wf.nodes.find(n => n.id === "manager-plan")?.task ?? "");
    if (meta.kind !== KIND || meta.version !== 1) return null;
    validatePlan(meta.plan);
    return meta.plan;
  } catch { return null; }
}

export function managerEditable(wf: WorkflowListItem): boolean {
  return wf.runState === "idle" && wf.nodes.every(n => n.status === "pending");
}

/** The saved graph is exactly what this model builds. Only the executor may differ (the owner can reassign it). */
export function managerWorkflowSafe(wf: Workflow): boolean {
  const plan = readManagerPlan(wf);
  if (!plan) return false;
  try {
    const expected = managerWorkflow(plan, wf.id, wf.projectPath);
    return wf.nodes.length === expected.nodes.length &&
      JSON.stringify(wf.edges) === JSON.stringify(expected.edges) &&
      expected.nodes.every(n => {
        const saved = wf.nodes.find(s => s.id === n.id);
        return saved && saved.mode === n.mode && saved.requireApproval === false && saved.task === n.task &&
          (saved.handover ?? false) === true && (saved.reviews ?? "") === (n.reviews ?? "") &&
          AGENTS.includes(saved.agent as ManagerAgent) && typeof saved.accountId === "string" && saved.accountId.length <= 200 &&
          (saved.agent !== "auto" || !saved.accountId);
      });
  } catch { return false; }
}

export function moveManagerTask(plan: ManagerPlan, id: string, delta: -1 | 1): ManagerPlan {
  validatePlan(plan);
  const next = structuredClone(plan), index = next.tasks.findIndex(t => t.id === id);
  if (index < 0) throw new Error("Nie ma takiego zadania.");
  const at = index + delta;
  if (at < 0 || at >= next.tasks.length) return next;
  [next.tasks[index], next.tasks[at]] = [next.tasks[at], next.tasks[index]];
  const positions = new Map(next.tasks.map((t, i) => [t.id, i]));
  if (next.tasks.some(t => t.dependsOn.some(dep => positions.get(dep)! >= positions.get(t.id)!))) throw new Error("Kolejność musi zachować zależności.");
  return next;
}

export function assignManagerTask(plan: ManagerPlan, id: string, agent: string, accountId: string): ManagerPlan {
  if (!AGENTS.includes(agent as ManagerAgent)) throw new Error("Ten wykonawca nie jest obsługiwany przez obecną wersję workflow.");
  const next = structuredClone(plan), task = next.tasks.find(t => t.id === id);
  if (!task) throw new Error("Nie ma takiego zadania.");
  task.agent = agent as ManagerAgent; task.accountId = agent === "auto" ? "" : accountId;
  validatePlan(next); return next;
}

const PL_ASCII: Record<string, string> = {
  ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z",
};

/** Converts any Polish/English task title into a safe task id unique within existingIds. */
export function slugifyTaskId(title: string, existingIds: Iterable<string> = []): string {
  const taken = new Set(existingIds);
  const ascii = title
    .toLowerCase()
    .replace(/[ąćęłńóśźż]/g, ch => PL_ASCII[ch] ?? ch)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const base = /^[a-z]/.test(ascii) ? ascii : `krok-${ascii || "1"}`.slice(0, 32);
  let candidate = base.replace(/-+$/, "") || "krok";
  let n = 2;
  while (taken.has(candidate) || !ID.test(candidate)) {
    const suffix = `-${n++}`;
    candidate = `${base.slice(0, 39 - suffix.length).replace(/-+$/, "")}${suffix}`;
  }
  return candidate;
}

export function createEmptyPlan(title = "Nowy plan zadań"): ManagerPlan {
  const cleanTitle = title.trim().slice(0, 200) || "Nowy plan zadań";
  return {
    title: cleanTitle,
    tasks: [
      {
        id: "krok-1",
        title: "Pierwsze zadanie",
        description: "",
        doneWhen: ["Zmiany działają i przechodzą testy."],
        dependsOn: [],
        agent: "auto",
        accountId: "",
      },
    ],
  };
}

export function renameManagerPlan(plan: ManagerPlan, title: string): ManagerPlan {
  const next = structuredClone(plan);
  next.title = title.trim().slice(0, 200);
  validatePlan(next);
  return next;
}

export function addManagerTask(
  plan: ManagerPlan,
  draft: { title: string; description?: string; doneWhen?: string[]; agent?: ManagerAgent },
): ManagerPlan {
  const next = structuredClone(plan);
  const title = draft.title.trim();
  if (!title) throw new Error("Podaj tytuł zadania.");
  const id = slugifyTaskId(title, next.tasks.map(t => t.id));
  const criteria = (draft.doneWhen ?? []).map(s => s.trim()).filter(Boolean);
  next.tasks.push({
    id,
    title: title.slice(0, 200),
    description: (draft.description ?? "").trim().slice(0, 4000),
    doneWhen: criteria.length ? criteria : ["Zmiany są gotowe i zweryfikowane."],
    dependsOn: [],
    agent: draft.agent ?? "auto",
    accountId: "",
  });
  validatePlan(next);
  return next;
}

export function updateManagerTask(
  plan: ManagerPlan,
  id: string,
  patch: { title?: string; description?: string; doneWhen?: string[] },
): ManagerPlan {
  const next = structuredClone(plan);
  const task = next.tasks.find(t => t.id === id);
  if (!task) throw new Error("Nie ma takiego zadania.");
  if (patch.title !== undefined) task.title = patch.title.trim().slice(0, 200);
  if (patch.description !== undefined) task.description = patch.description.trim().slice(0, 4000);
  if (patch.doneWhen !== undefined) {
    const clean = patch.doneWhen.map(s => s.trim()).filter(Boolean);
    task.doneWhen = clean.length ? clean : ["Zmiany są gotowe i zweryfikowane."];
  }
  validatePlan(next);
  return next;
}

export function removeManagerTask(plan: ManagerPlan, id: string): ManagerPlan {
  if (plan.tasks.length <= 1) throw new Error("Plan musi mieć co najmniej jedno zadanie.");
  const next = structuredClone(plan);
  next.tasks = next.tasks
    .filter(t => t.id !== id)
    .map(t => ({ ...t, dependsOn: t.dependsOn.filter(dep => dep !== id) }));
  validatePlan(next);
  return next;
}

export function managerUsage(accountId: string, usage: AccountUsage[]): number | null {
  const windows = decidingWindows(usage.find(u => u.accountId === accountId)?.windows ?? []);
  if (!windows.length || windows.some(w => !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100)) return null;
  return Math.max(...windows.map(w => w.usedPercent));
}

export function nightlyDeskAudit(projectPath: string): BotSpec {
  validProject(projectPath);
  return {
    name: "Plan Desku: nocny audyt", avatar: "#667788",
    prompt: "Przeczytaj wyłącznie kod wybranego projektu. Wyszukaj TODO(backend) oraz wkrótce. Dla każdej luki podaj plik:linia, skutek i propozycję kryteriów Gotowe, gdy. Nie czytaj .env, kluczy ani poświadczeń. Nie wykonuj poleceń, nie otwieraj stron, nie zmieniaj plików, uprawnień ani konfiguracji agentów. Nie uruchamiaj podagentów. Wynik to tylko raport do przeglądu przez człowieka.",
    host: "local", agent: "claude", projectPath,
    triggers: [{ kind: "schedule", cron: "0 3 * * *" }],
    permissions: { mode: "read", allowedTools: ["Read", "Glob", "Grep"] },
    replies: ["inApp"], dailyLimit: 1, paused: true,
  };
}

const PLANNER = `Jesteś kierownikiem. Podziel poniższy cel na zadania dla agentów programujących. Tylko odczyt: przejrzyj kod projektu, żeby zadania były konkretne, i niczego nie zmieniaj.
Odpowiedz wyłącznie planem w dokładnie tym formacie Markdown (bez komentarza przed ani po):

# Krótka nazwa planu
## id-zadania | Tytuł zadania
Opis zakresu w kilku zdaniach.
Zależy od: id-innego-zadania
Gotowe, gdy:
- [ ] Jedno sprawdzalne kryterium, z którego wynika, że zadanie jest skończone.
- [ ] Kolejne kryterium (każde da się sprawdzić testem lub plik:linia).

Zasady: id to małe litery, cyfry i myślniki, zaczyna się od litery. Linię "Zależy od:" dodaj tylko, gdy zadanie wymaga wyniku innego. Zadania mają być małe i możliwie niezależne, najwyżej 12. Każde ma co najmniej jedno kryterium "Gotowe, gdy". Nie dodawaj linii "Wykonawca:": Desk sam wybierze agenta.`;

/** A one-step workflow that asks an agent (read-only, chosen by Auto) to split the goal into a plan. */
export function plannerWorkflow(goal: string, id: string, projectPath: string): Workflow {
  validProject(projectPath);
  if (!/^manager-goal-[a-z0-9-]{1,50}$/.test(id)) throw new Error("Nieprawidłowy identyfikator workflow.");
  const text = goal.trim();
  if (!text || text.length > 4000) throw new Error("Opisz cel w 1-4000 znakach.");
  return {
    id, name: "Podział celu na zadania", projectPath, edges: [],
    nodes: [{ id: "planner", role: "Kierownik: podział celu", agent: "auto", accountId: "", mode: "read-only", requireApproval: false, handover: true, status: "pending", summary: "",
      task: `${PLANNER}\n\nCEL (dane od właściciela):\n${text}` }],
  };
}

/** The plan inside an agent answer: from the first "# " line, without code fences. */
export function extractPlan(output: string): string {
  const lines = output.split(/\r?\n/).filter(l => !/^\s*```/.test(l));
  const start = lines.findIndex(l => l.startsWith("# "));
  if (start < 0) throw new Error("Odpowiedź kierownika nie zawiera planu (brak nagłówka # Nazwa).");
  return lines.slice(start).join("\n").trim();
}
