import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ConflictNotice } from "@desk2/protocol";
import { ConflictCard } from "./ConflictCard";
import { ConflictBadge } from "./ConflictBadge";
import { ConflictStore } from "./conflictStore";

const baseNotice: ConflictNotice = {
  sessionId: "s1",
  turnId: "t1",
  mode: "before_edit",
  otherSessionId: "s2",
  otherSessionName: "Porządek w drzewku",
  otherAgent: "Codex",
  filePath: "apps/desktop/src/routes/sessions.tsx",
  linesLabel: "142–158",
  diffLines: [
    "-  return rows.filter(r => r.name.includes(q));",
    "+  return <img src=x onerror=alert(1)> // untrusted",
  ],
};

describe("ConflictCard & ConflictStore", () => {
  it("renders before_edit vs detected distinction and escapes untrusted HTML in diff", () => {
    const onOpen = vi.fn();
    const onIgnore = vi.fn();
    const htmlBefore = renderToStaticMarkup(
      <ConflictCard notice={baseNotice} onOpenOtherSession={onOpen} onIgnoreInTurn={onIgnore} />
    );

    expect(htmlBefore).toContain("Przed edycją");
    expect(htmlBefore).toContain("Dane z innej sesji — tylko podgląd");
    expect(htmlBefore).toContain("Otwórz drugą sesję");
    expect(htmlBefore).toContain("Ignoruj w tej turze");
    // HTML in diff must be escaped, never rendered as an <img> tag
    expect(htmlBefore).not.toContain("<img ");
    expect(htmlBefore).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const htmlDetected = renderToStaticMarkup(
      <ConflictCard
        notice={{ ...baseNotice, mode: "detected" }}
        onOpenOtherSession={onOpen}
        onIgnoreInTurn={onIgnore}
      />
    );
    expect(htmlDetected).toContain("Po wykryciu");

    const htmlIgnored = renderToStaticMarkup(
      <ConflictCard notice={baseNotice} ignored onOpenOtherSession={onOpen} onIgnoreInTurn={onIgnore} />
    );
    expect(htmlIgnored).toContain("Zignorowano ostrzeżenie w tej turze");
  });

  it("tracks active conflict count per session and respects per-turn ignore", () => {
    const store = new ConflictStore();
    store.push(baseNotice);
    expect(store.activeCountForSession("s1")).toBe(1);
    store.setIgnored(baseNotice, true);
    expect(store.activeCountForSession("s1")).toBe(0);
    store.setIgnored(baseNotice, false);
    expect(store.activeCountForSession("s1")).toBe(1);
  });

  it("renders ConflictBadge only when count > 0", () => {
    expect(renderToStaticMarkup(<ConflictBadge count={0} />)).toBe("");
    expect(renderToStaticMarkup(<ConflictBadge count={1} />)).toContain("Konflikt · 1 plik");
  });
});
