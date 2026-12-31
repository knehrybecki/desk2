import { AgentAvatar, SplitButton, WaitingCard, restOutOfView, type Translate } from "@desk2/ui";
import type { ReactNode } from "react";

function icon(path: string, width = 1.75) {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

export function NewConversation({ tr, shortcut, open, onOpenChange, newChat, newTempChat, noTemp }: {
  tr: Translate;
  shortcut: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  newChat: () => void;
  newTempChat: () => void;
  /** Why a temporary one cannot be made here. */
  noTemp?: string;
}) {
  const title = tr("Nowa rozmowa w czystym folderze");
  return (
    <SplitButton label={tr("Nowa")} icon={icon("M12 5v14M5 12h14", 2)} menuLabel={tr("Rodzaj nowej rozmowy")}
      title={shortcut ? title + " (" + shortcut + ")" : title}
      open={open} onOpenChange={onOpenChange} onClick={newChat}
      items={[
        { label: tr("Nowa rozmowa"), icon: icon("M4 4h16v12H9l-5 4z"), shortcut, onSelect: newChat },
        { label: tr("Tymczasowa"), className: "temp-chat", description: noTemp ?? tr("znika po zamknięciu albo po 24 h"), disabled: !!noTemp,
          icon: icon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2"), onSelect: newTempChat },
      ]}
    />
  );
}

export function WaitingConversation({ row }: { row: {
  title: string; titleNode: ReactNode; time: string; av: string; status: string; statusWord: string;
  stateText: string; icon: string; hasDetail: boolean; detailNode: ReactNode; active: boolean; pick: () => void;
} }) {
  return (
    <WaitingCard variant="conversation" name={row.title} heading={row.titleNode} since={row.time}
      face={<AgentAvatar id={row.av} size="sm" status={row.status} />}
      context={row.statusWord} question={row.hasDetail && row.detailNode} onOpen={row.pick} active={row.active}>
      <span className="se-state c-mk" ref={restOutOfView} data-status={row.status} role="img" aria-label={row.stateText} title={row.stateText}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={row.icon} /></svg>
      </span>
    </WaitingCard>
  );
}
