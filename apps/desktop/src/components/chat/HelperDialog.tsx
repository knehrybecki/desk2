import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTr } from "@/dc/useTr";
import { subagentCards, type Block, type SubagentBlock, type Turn } from "@/lib/chatModel";
import { AnswerParts } from "./AnswerParts";
import { RichMarkdown } from "./RichMarkdown";

function blockOf(blocks: Block[], id: string): SubagentBlock | undefined {
  for (const b of blocks) {
    if (b.kind !== "subagent") continue;
    const hit = b.id === id ? b : blockOf(b.children, id);
    if (hit) return hit;
  }
}

/** The work of one agent inside a chat, in the newest answer that has it. */
export function helperWork(turns: readonly Turn[], id: string) {
  for (const turn of turns.toReversed()) {
    const block = turn.role === "agent" ? blockOf(turn.blocks, id) : undefined;
    if (block && turn.role === "agent") return { turnId: turn.id, block, card: subagentCards(turn.blocks).find((c) => c.id === id)! };
  }
  return null;
}

/** What an agent without a tile of its own does, live, opened from the list of sessions. */
export function HelperDialog({ chatId, turns, root, helperId, onClose }: { chatId: string; turns: readonly Turn[]; root: string; helperId: string; onClose: () => void }) {
  const tr = useTr();
  const ref = useRef<HTMLDialogElement>(null);
  const work = helperWork(turns, helperId);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);
  const said = work?.block.children.some((b) => b.kind === "text" && b.text.trim() === work.card.result.trim());
  return createPortal(
    <dialog
      ref={ref}
      className="dialog se-helper-dialog"
      aria-labelledby="se-helper-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="row" style={{ gap: 8 }}>
        <div className="subheading grow" id="se-helper-title">{work ? work.card.task || work.card.agent : tr("Podgląd podagenta")}</div>
        <button type="button" className="icon-btn" aria-label={tr("Zamknij")} title={tr("Zamknij")} onClick={onClose}><X size={16} /></button>
      </div>
      {work && <p className="muted" role="status" style={{ margin: 0 }}>{work.card.agent} · {tr(work.card.status === "running" ? "pracuje" : work.card.status === "failed" ? "błąd" : "zakończony")}</p>}
      <div className="se-helper-work" tabIndex={0}>
        {!work ? <p className="muted">{tr("Tej pracy nie ma już w rozmowie.")}</p>
          : !work.block.children.length && !work.card.result ? <p className="muted">{tr("Podagent jeszcze nic nie zrobił.")}</p>
          : <>
            <AnswerParts chatId={chatId} turnId={work.turnId} blocks={work.block.children} view="full" root={root} running={work.card.status === "running"} nested />
            {!said && work.card.result.trim() && <div className="say"><RichMarkdown text={work.card.result} root={root} /></div>}
          </>}
      </div>
    </dialog>,
    document.body,
  );
}
