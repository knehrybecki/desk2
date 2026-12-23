import type { Artifact } from "@desk2/protocol";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTr } from "@/dc/useTr";
import { KindIcon, StateBadge } from "./ArtifactCard";
import { KIND_NAME, switchArtifact } from "./artifactData";

/** The name of the open artifact; with others in the project it opens the list of them. */
export function ArtifactPicker({ artifact, all, open, setOpen }: { artifact: Artifact; all: Artifact[]; open: boolean; setOpen: (open: boolean) => void }) {
  const tr = useTr();
  const box = useRef<HTMLSpanElement>(null);
  const project = all.filter((a) => a.project === artifact.project);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
    const close = () => setOpen(false);
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", onDown, true);
    // A click in the page of the artifact never reaches Desk; it only takes the focus.
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", close);
    };
  }, [open, setOpen]);
  const name = (
    <>
      <KindIcon kind={artifact.kind} />
      <span className="section">{artifact.name}</span>
    </>
  );
  if (project.length < 2) return <span className="row art-name">{name}</span>;
  return (
    <span className="art-pick" ref={box}>
      <button type="button" className="row art-name" aria-haspopup="menu" aria-expanded={open} title={tr("Artefakty projektu")} onClick={() => setOpen(!open)}>
        {name}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="menu"
          role="menu"
          aria-label={tr("Artefakty projektu")}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role='menuitem']")];
            items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus();
          }}
        >
          {project.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              aria-current={a.id === artifact.id || undefined}
              onClick={() => {
                setOpen(false);
                if (a.id !== artifact.id) switchArtifact(a.id);
              }}
            >
              <span className="row art-name">
                <KindIcon kind={a.kind} />
                <span>{a.name}</span>
              </span>
              <span className="row">
                {a.state ? <StateBadge state={a.state} /> : <span className="caption muted">{tr(KIND_NAME[a.kind])}</span>}
                {a.id === artifact.id && <Check size={14} aria-hidden="true" />}
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
