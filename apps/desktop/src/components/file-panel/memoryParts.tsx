import { useRef, useState, type ReactNode } from "react";
import type { ProjectMemory } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import type { MemoryHandle } from "@/lib/projectMemory";
import { useToast } from "@/components/ui/toast";

export function MemoryState({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="mem-state">
      <span aria-hidden="true">{icon}</span>
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}

/** The number of the last change in this window: an older message must not take back a newer change. */
let last = 0;

/** A change of the owner: shows its result, says what happened and can take it back. False: it did not happen. */
export function useMemoryChange(root: string, handle: Pick<MemoryHandle, "take">) {
  const tr = useTr();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const change = async (run: () => Promise<ProjectMemory | null>, said: string, undoable = true): Promise<boolean> => {
    if (working.current) return false;
    working.current = true;
    setBusy(true);
    try {
      handle.take(await run());
      const mine = undoable ? ++last : last;
      toast(said, undoable ? tr("Cofnij") : undefined, undoable ? () => {
        if (mine !== last) {
          toast(tr("Nie można cofnąć, bo pamięć zmieniła się później."));
          return;
        }
        last += 1;
        void api.projectMemoryUndo(root).then(handle.take, (e) => toast(String(e), undefined, undefined, undefined, "bad"));
      } : undefined);
      return true;
    } catch (e) {
      toast(String(e), undefined, undefined, undefined, "bad");
      return false;
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return { change, busy };
}
