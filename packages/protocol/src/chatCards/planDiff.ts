/** Deterministic v1 -> v2 diffing and reply formatting for plan `schemat` cards. */
import type { CardLocale } from "./compute";
import { parseChatCard } from "./parse";
import { schematEdgeKey } from "./schematLayout";
import { CHAT_CARD_FENCE, type SchematCard, type SchematChange } from "./types";

export interface PlanDiff {
  addedNodes: string[];
  removedNodes: string[];
  changedNodes: string[];
  addedEdges: string[];
  removedEdges: string[];
  changedEdges: string[];
  resolvedQuestions: string[];
  addedQuestions: string[];
  hasChanges: boolean;
}

export function isPlanSchemat(card: SchematCard): boolean {
  return (
    card.tryb === "plan" ||
    card.wersja !== undefined ||
    Boolean(card.artefaktId) ||
    Boolean(card.pytania?.length) ||
    card.wezly.some((n) => Boolean(n.zmiana) || Boolean(n.pliki?.length)) ||
    card.linie.some((l) => Boolean(l[3]))
  );
}

export function schematChangeLabel(change: SchematChange | undefined, locale: CardLocale = "pl"): string {
  if (locale === "en") {
    if (change === "nowy") return "+ New";
    if (change === "zmieniony") return "~ Changed";
    if (change === "usuniety") return "− Removed";
    return "Unchanged";
  }
  if (change === "nowy") return "+ Nowy";
  if (change === "zmieniony") return "~ Zmieniony";
  if (change === "usuniety") return "− Usunięty";
  return "Bez zmian";
}

export function diffPlanCards(prev: SchematCard, next: SchematCard): PlanDiff {
  const prevNodes = new Map(prev.wezly.map((n) => [n.id, n]));
  const nextNodes = new Map(next.wezly.map((n) => [n.id, n]));

  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const changedNodes: string[] = [];

  for (const [id, n] of nextNodes) {
    const old = prevNodes.get(id);
    if (!old) {
      addedNodes.push(id);
    } else if (
      old.nazwa !== n.nazwa ||
      old.opis !== n.opis ||
      old.zmiana !== n.zmiana ||
      (old.pliki ?? []).join("|") !== (n.pliki ?? []).join("|")
    ) {
      changedNodes.push(id);
    }
  }
  for (const id of prevNodes.keys()) {
    if (!nextNodes.has(id)) removedNodes.push(id);
  }

  const prevEdges = new Map(prev.linie.map((e) => [schematEdgeKey(e[0], e[1]), e]));
  const nextEdges = new Map(next.linie.map((e) => [schematEdgeKey(e[0], e[1]), e]));

  const addedEdges: string[] = [];
  const removedEdges: string[] = [];
  const changedEdges: string[] = [];

  for (const [key, e] of nextEdges) {
    const old = prevEdges.get(key);
    if (!old) addedEdges.push(key);
    else if ((old[2] ?? "") !== (e[2] ?? "") || old[3] !== e[3]) changedEdges.push(key);
  }
  for (const key of prevEdges.keys()) {
    if (!nextEdges.has(key)) removedEdges.push(key);
  }

  const prevQ = new Set((prev.pytania ?? []).map((q) => q.id));
  const nextQ = new Set((next.pytania ?? []).map((q) => q.id));
  const resolvedQuestions = [...prevQ].filter((id) => !nextQ.has(id));
  const addedQuestions = [...nextQ].filter((id) => !prevQ.has(id));

  const hasChanges =
    addedNodes.length > 0 ||
    removedNodes.length > 0 ||
    changedNodes.length > 0 ||
    addedEdges.length > 0 ||
    removedEdges.length > 0 ||
    changedEdges.length > 0 ||
    resolvedQuestions.length > 0 ||
    addedQuestions.length > 0;

  return {
    addedNodes,
    removedNodes,
    changedNodes,
    addedEdges,
    removedEdges,
    changedEdges,
    resolvedQuestions,
    addedQuestions,
    hasChanges,
  };
}

export function findPlanVersionInTexts(
  texts: Iterable<string>,
  artefaktId: string,
  version: number,
): SchematCard | null {
  const fenceRe = new RegExp("```" + CHAT_CARD_FENCE + "\\s*\\n([\\s\\S]*?)```", "g");
  let found: SchematCard | null = null;
  for (const text of texts) {
    if (!text || !text.includes(CHAT_CARD_FENCE)) continue;
    fenceRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = fenceRe.exec(text)) !== null) {
      const parsed = parseChatCard(match[1] ?? "");
      if (
        parsed.status === "ok" &&
        parsed.card.karta === "schemat" &&
        isPlanSchemat(parsed.card) &&
        parsed.card.artefaktId === artefaktId &&
        parsed.card.wersja === version
      ) {
        found = parsed.card;
      }
    }
  }
  return found;
}

export function formatPlanReply(
  card: SchematCard,
  comments: Record<string, string>,
  choices: Record<string, string>,
  locale: CardLocale = "pl",
): string {
  const versionSuffix = card.wersja ? ` (v${card.wersja})` : "";
  const commentEntries = Object.entries(comments)
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([, v]) => v.length > 0);

  const lines: string[] = [];
  if (commentEntries.length > 0) {
    lines.push(
      locale === "en"
        ? `Plan feedback for "${card.tytul}"${versionSuffix}:`
        : `Uwagi do planu „${card.tytul}”${versionSuffix}:`,
    );
    for (const [key, text] of commentEntries) {
      if (key.startsWith("node:")) {
        const id = key.slice(5);
        const node = card.wezly.find((n) => n.id === id);
        const label = node ? node.nazwa : id;
        lines.push(locale === "en" ? `- [Node: ${label}] ${text}` : `- [Węzeł: ${label}] ${text}`);
      } else if (key.startsWith("edge:")) {
        const id = key.slice(5);
        const edge = card.linie.find((e) => schematEdgeKey(e[0], e[1]) === id);
        const label = edge ? `${edge[0]} → ${edge[1]}${edge[2] ? ` (${edge[2]})` : ""}` : id;
        lines.push(locale === "en" ? `- [Edge: ${label}] ${text}` : `- [Połączenie: ${label}] ${text}`);
      } else {
        lines.push(`- [${key}] ${text}`);
      }
    }
  } else {
    lines.push(
      locale === "en"
        ? `Approved plan "${card.tytul}"${versionSuffix}.`
        : `Zatwierdzam plan „${card.tytul}”${versionSuffix}.`,
    );
  }

  const questions = card.pytania ?? [];
  const answered = questions.filter((q) => Boolean(choices[q.id]?.trim()));
  if (answered.length > 0) {
    lines.push("", locale === "en" ? "Decisions:" : "Decyzje:");
    for (const q of answered) {
      lines.push(`- ${q.gdzie}: ${choices[q.id]}`);
    }
  }

  return lines.join("\n");
}
