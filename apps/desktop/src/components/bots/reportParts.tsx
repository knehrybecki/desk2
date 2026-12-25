/** The pieces the card of a run and the reader of a report share. */
import { useEffect, useState } from "react";
import { CircleAlert, CircleCheck, CircleX, Copy, Check, FileText, Info, Lock, MessageSquare, SkipForward, TriangleAlert } from "lucide-react";
import { caseText, type ReportCase } from "@desk2/protocol";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import type { RunState } from "./runView";
import "./report.css";

export type Group = "urgent" | "important" | "info";

export const GROUP_NAMES: Record<Group, string> = { urgent: "Pilne", important: "Ważne", info: "Do wiadomości" };
export const GROUP_ICONS = { urgent: TriangleAlert, important: CircleAlert, info: Info };

/** The sign of a state: its shape says it, the colour only repeats it. */
export function StateIcon({ state, size }: { state: RunState; size: number }) {
  if (state === "running") return <span className="br-live" aria-hidden="true" />;
  const Sign = state === "urgent" ? TriangleAlert
    : state === "important" ? CircleAlert
    : state === "calm" || state === "quiet" ? CircleCheck
    : state === "denied" ? Lock
    : state === "failed" ? CircleX
    : state === "skipped" ? SkipForward
    : FileText;
  return <Sign size={size} strokeWidth={1.75} aria-hidden="true" />;
}

/** An icon button that copies, and says so for a moment. */
export function CopyIcon({ text, label }: { text: string; label: string }) {
  const tr = useTr();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const name = copied ? tr("Skopiowano") : tr(label);
  return (
    <button type="button" className="br-ik" aria-label={name} title={name} onClick={() => void copyText(text).then(() => setCopied(true), () => setCopied(false))}>
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  );
}

export function Case({ item, onDiscuss }: { item: ReportCase; onDiscuss?: (what: string) => void }) {
  const tr = useTr();
  return (
    <li className="br-case">
      {item.title && <div className="br-case-title"><RichMarkdown text={item.title} short /></div>}
      {item.text && <RichMarkdown text={item.text} short />}
      {item.action && (
        <div className="br-case-do">
          <RichMarkdown text={`**${tr("Zrób:")}** ${item.action}`} short />
        </div>
      )}
      {item.command && (
        <div className="br-cmd">
          <code>{item.command}</code>
          <CopyIcon text={item.command} label="Kopiuj polecenie" />
        </div>
      )}
      {(item.source || onDiscuss) && (
        <div className="br-case-foot">
          {item.source && <RichMarkdown text={item.source} short />}
          <span className="br-gap" />
          {onDiscuss && (
            <button type="button" className="br-btn br-quiet" onClick={() => onDiscuss(caseText(item, tr("Zrób:")))}>
              <MessageSquare size={14} aria-hidden="true" />
              {tr("Omów")}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function CaseGroup({ group, items, onDiscuss, anchor }: { group: Group; items: ReportCase[]; onDiscuss?: (what: string) => void; anchor?: boolean }) {
  const tr = useTr();
  if (!items.length) return null;
  const Sign = GROUP_ICONS[group];
  return (
    <section className="br-group" data-group={group}>
      <h4 data-section={anchor ? group : undefined} tabIndex={anchor ? -1 : undefined}>
        <Sign size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{tr(GROUP_NAMES[group])}</span>
        <span className="br-count">{items.length}</span>
      </h4>
      <ul>
        {items.map((item, i) => <Case key={i} item={item} onDiscuss={onDiscuss} />)}
      </ul>
    </section>
  );
}
