import { useTr } from "@/dc/useTr";
import type { ThreadMeta } from "@/lib/chatStore";
import { pausedBy } from "@/lib/diskPauses";
import { useWorktreeDisk } from "@/lib/worktreeDisk";

/** Why a conversation stands still: the disk with its folder is not plugged in. */
export function DiskPauseBar({ meta }: { meta: ThreadMeta }) {
  const tr = useTr();
  const view = useWorktreeDisk();
  const disk = pausedBy(view, meta);
  if (!disk) return null;
  const text = disk.present && view.locked
    ? tr("Dysk „{disk}” jest z powrotem. Sesje ruszą, gdy odblokujesz Deska.")
    : tr("Wstrzymane: dysk „{disk}” jest odłączony. Rozmowa zostaje i ruszy dalej, gdy go podłączysz. Co teraz napiszesz, zaczeka.");
  return <div role="status" className="t-amber" style={{ flex: "none", padding: "8px 12px", fontSize: 12, borderBottom: "1px solid var(--hairline)" }}>{text.replace("{disk}", disk.name)}</div>;
}
