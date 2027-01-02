// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConflictNotice } from "@desk2/protocol";
import { ConflictCard } from "./ConflictCard";
import { ConflictBadge } from "./ConflictBadge";
import { SessionConflictStack } from "./SessionConflictStack";
import { ConflictStore, formatConflictPath } from "./conflictStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseNotice: ConflictNotice = {
  sessionId: "seschat:lead",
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

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(node: React.ReactElement) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root!.render(node);
  });
  return host;
}

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

describe("ConflictCard, SessionConflictStack & ConflictStore", () => {
  it("collapses diff by default, expands on click, escapes untrusted HTML, and hides ignored card", async () => {
    const onOpen = vi.fn();
    const onIgnore = vi.fn();

    // Default render: diff is collapsed (no diff lines mounted initially)
    const htmlBefore = renderToStaticMarkup(
      <ConflictCard notice={baseNotice} onOpenOtherSession={onOpen} onIgnoreInTurn={onIgnore} />,
    );
    expect(htmlBefore).toContain("Przed edycją");
    expect(htmlBefore).toContain("Pokaż linie");
    expect(htmlBefore).not.toContain("Dane z innej sesji — tylko podgląd");
    expect(htmlBefore).toContain("Otwórz drugą sesję");
    expect(htmlBefore).toContain("Ignoruj w tej turze");

    // Expanding diff on click reveals plain-text escaped lines (never raw <img>)
    const el = await mount(
      createElement(ConflictCard, {
        notice: baseNotice,
        onOpenOtherSession: onOpen,
        onIgnoreInTurn: onIgnore,
      }),
    );
    const toggleBtn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Pokaż linie"),
    )!;
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      toggleBtn.click();
    });
    expect(el.textContent).toContain("Dane z innej sesji — tylko podgląd");
    expect(el.querySelector("img")).toBeNull();
    expect(el.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");

    // Detected badge
    const htmlDetected = renderToStaticMarkup(
      <ConflictCard
        notice={{ ...baseNotice, mode: "detected" }}
        onOpenOtherSession={onOpen}
        onIgnoreInTurn={onIgnore}
      />,
    );
    expect(htmlDetected).toContain("Po wykryciu");

    // Ignored card disappears instead of leaving a separate frame
    const htmlIgnored = renderToStaticMarkup(
      <ConflictCard notice={baseNotice} ignored onOpenOtherSession={onOpen} onIgnoreInTurn={onIgnore} />,
    );
    expect(htmlIgnored).toBe("");
  });

  it("formats absolute paths relative to projectRoot and shortens deep paths", () => {
    const formatted = formatConflictPath(
      "/Users/kamil/Documents/projects/desk_2.0/apps/desktop/src-tauri/src/screen/replay/guard.rs",
      "/Users/kamil/Documents/projects/desk_2.0",
    );
    expect(formatted.relative).toBe("apps/desktop/src-tauri/src/screen/replay/guard.rs");
    expect(formatted.short).toBe("apps/…/replay/guard.rs");
    expect(formatted.short).not.toContain("/Users/kamil");
  });

  it("deduplicates by (sessionId, filePath), matches canonical slug IDs, and clears turns cleanly", () => {
    const store = new ConflictStore();
    store.push(baseNotice);
    // Same file from another session or another turn updates in place instead of creating duplicates
    store.push({ ...baseNotice, turnId: "t1", otherSessionId: "s3", otherSessionName: "Inna" });
    store.push({ ...baseNotice, turnId: "t2", otherSessionId: "s4" });

    expect(store.forSession("seschat:lead")).toHaveLength(1);
    expect(store.forSession("lead")).toHaveLength(1);
    expect(store.activeCountForSession("lead")).toBe(1);

    // Ignoring keeps ignored state if same file repeats in same turn
    store.setIgnored(baseNotice, true);
    expect(store.activeCountForSession("seschat:lead")).toBe(0);
    store.push({ ...baseNotice, turnId: "t2", otherSessionId: "s5" });
    expect(store.activeCountForSession("seschat:lead")).toBe(0);

    // Clearing old turn wipes stale warnings
    store.clearTurn("lead", "t3");
    expect(store.forSession("seschat:lead")).toHaveLength(0);
  });

  it("collapses multiple active warnings into one summary row and aggregates many ignored warnings into one compact bar", async () => {
    const store = new ConflictStore();
    const files = [
      "apps/desktop/src-tauri/src/screen/replay/guard.rs",
      "apps/desktop/src-tauri/src/screen/replay/mod.rs",
      "apps/desktop/src-tauri/src/screen/replay/linux.rs",
      "apps/desktop/src-tauri/src/screen/replay/win.rs",
    ];
    for (const filePath of files) {
      store.push({ ...baseNotice, filePath });
    }

    const el = await mount(
      createElement(SessionConflictStack, {
        sessionId: "seschat:lead",
        projectRoot: "/Users/kamil/Documents/projects/desk_2.0",
        store,
      }),
    );

    // Initially collapsed into ONE summary row, zero expanded ConflictCard boxes
    expect(el.querySelectorAll(".cf-summary")).toHaveLength(1);
    expect(el.querySelectorAll(".cf-card")).toHaveLength(0);
    expect(el.textContent).toContain("Konflikt plików w innych sesjach");
    expect(el.textContent).toContain("Ignoruj wszystkie");

    // Click "Ignoruj wszystkie" -> active summary disappears and ONLY ONE compact ignored bar renders
    const ignoreAllBtn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Ignoruj wszystkie"),
    )!;
    await act(async () => {
      ignoreAllBtn.click();
    });
    expect(el.querySelectorAll(".cf-summary")).toHaveLength(0);
    expect(el.querySelectorAll(".cf-card")).toHaveLength(0);
    expect(el.querySelectorAll(".cf-ignored-bar")).toHaveLength(1);
    expect(el.textContent).toContain("Zignorowano: 4");

    // Click "Przywróć" -> restores active warnings
    const restoreBtn = [...el.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Przywróć"),
    )!;
    await act(async () => {
      restoreBtn.click();
    });
    expect(el.querySelectorAll(".cf-summary")).toHaveLength(1);
    expect(el.querySelectorAll(".cf-ignored-bar")).toHaveLength(0);

    // Ignore all again, then dismiss with "Zamknij" -> stack disappears completely
    await act(async () => {
      [...el.querySelectorAll("button")]
        .find((b) => b.textContent?.includes("Ignoruj wszystkie"))!
        .click();
    });
    const dismissBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Zamknij"]')!;
    await act(async () => {
      dismissBtn.click();
    });
    expect(el.querySelector(".cf-stack")).toBeNull();
  });

  it("renders ConflictBadge only when count > 0", () => {
    expect(renderToStaticMarkup(<ConflictBadge count={0} />)).toBe("");
    expect(renderToStaticMarkup(<ConflictBadge count={1} />)).toContain("Konflikt · 1 plik");
  });
});
