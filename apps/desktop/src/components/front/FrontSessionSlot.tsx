import type { KeyboardEvent } from "react";
import { useTr } from "@/dc/useTr";
import { useFrontSummary } from "@/lib/frontSource";

export interface FrontHeaderSwitcherProps {
  projectPath: string;
  active: boolean;
  onSelect: (openFront: boolean) => void;
}

/**
 * Segmented "Sesja | Ekrany" switcher for a project's frame header.
 * Renders nothing when the project has no recognized web front.
 * Uses `useFrontSummary` so streaming 300 views without changing the open count does not re-render it.
 */
export function FrontHeaderSwitcher({ projectPath, active, onSelect }: FrontHeaderSwitcherProps) {
  const tr = useTr();
  const summary = useFrontSummary(projectPath);

  if (!summary.hasFront) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      onSelect(!active);
    }
  };

  const countClass =
    summary.openCount > 0
      ? "fr-tab-cnt"
      : summary.isClean
        ? "fr-tab-cnt is-ok"
        : summary.isRunning || summary.hasFailed
          ? "fr-tab-cnt is-amber"
          : "";

  return (
    <div
      className="fr-proj-tabs"
      role="group"
      aria-label={tr("Widok projektu")}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="fr-proj-tab"
        aria-pressed={!active}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(false);
        }}
      >
        {tr("Sesja")}
      </button>
      <button
        type="button"
        className="fr-proj-tab"
        aria-pressed={active}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(true);
        }}
      >
        <span>{tr("Ekrany")}</span>
        {summary.openCount > 0 ? (
          <span className={countClass} aria-label={tr("Otwarte problemy")}>
            {summary.openCount}
          </span>
        ) : summary.isClean ? (
          <span className={countClass} aria-hidden="true">
            0
          </span>
        ) : null}
      </button>
    </div>
  );
}

export interface FrontTreeRowProps {
  projectPath: string;
  depth: number;
  more?: boolean;
  active: boolean;
  onOpen: () => void;
}

/**
 * "Ekrany" row shown under a session in the Sessions tree, only when the project has a recognized front.
 */
export function FrontTreeRow({ projectPath, depth, more, active, onOpen }: FrontTreeRowProps) {
  const tr = useTr();
  const summary = useFrontSummary(projectPath);

  if (!summary.hasFront) return null;

  return (
    <button
      type="button"
      className="se-helper row fr-tree-row"
      data-depth={depth}
      data-rails={more ? "0" : undefined}
      aria-current={active ? "page" : undefined}
      onClick={onOpen}
    >
      <span className="se-knot" aria-hidden="true" />
      <span className="se-hname grow cut">{tr("Ekrany")}</span>
      {summary.openCount > 0 && (
        <span className="fr-tab-cnt" aria-label={tr("Otwarte problemy")}>
          {summary.openCount}
        </span>
      )}
    </button>
  );
}
