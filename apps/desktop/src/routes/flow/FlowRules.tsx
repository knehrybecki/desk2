import type { FlowDef } from "@desk2/protocol";
import { TriangleAlert } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { rules } from "./flowModel";

/** What the owner agrees to: how it ends, what happens to a stuck case and to the code. */
export function FlowRules({ def, git }: { def: FlowDef; git: boolean }) {
  const tr = useTr();
  return (
    <section className="fl-rules" aria-label={tr("Zasady")}>
      {rules(def, tr, git).map((r) => (
        <div key={r.key}>
          <span className="caption muted">{r.label}</span>
          <span>{r.text}</span>
        </div>
      ))}
      {def.measure && (
        <div>
          <span className="caption muted">{tr("Hałas pomiarów czasu")}</span>
          <span>{tr("Mierzy Desk, nie agent. Na zajętym komputerze czas może się wahać — dla pomiarów czasu zalecamy zasilacz i próg szumu min. 3–5%.")}</span>
        </div>
      )}
    </section>
  );
}

/** What the owner should know before the click. */
export function FlowWarnings({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <div className="fl-warn">
      <TriangleAlert size={14} aria-hidden="true" />
      <div>
        {list.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </div>
    </div>
  );
}
