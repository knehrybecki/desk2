import type { ReactNode } from "react";

export interface WaitingCardProps {
  name: string;
  face?: ReactNode;
  context?: ReactNode;
  question: ReactNode;
  since?: ReactNode;
  rowId?: string;
  error?: boolean;
  children?: ReactNode;
  onOpen?: () => void;
  variant?: "hero" | "list" | "conversation";
  heading?: ReactNode;
  active?: boolean;
}

/** The hero can hold a full request and actions. Compact rows only open the original request. */
export function WaitingCard({ name, face, context, question, since, rowId, error, children,
  variant = "hero", onOpen, heading = name, active }: WaitingCardProps) {
  if (variant === "list") return (
    <button type="button" className="kw-row" onClick={onOpen}>
      {face}
      <span className="kw-two">
        <span className="kw-who" title={typeof context === "string" && context ? name + " · " + context : name}>
          <b className="kw-line">{heading}</b>
          {since && <span className="kw-num kw-since">{since}</span>}
        </span>
        <span className="kw-asks kw-soft" title={typeof question === "string" ? question : undefined}>
          {context && <>{context} · </>}{question}
        </span>
      </span>
    </button>
  );
  if (variant === "conversation") return (
    <button type="button" className="conv-main c-it" aria-current={active} title={name} onClick={onOpen}>
      <span className="conv-face">{face}</span>
      <span className="c-tx">
        <span className="c-l1"><b className="cut">{heading}</b><time className="conv-time">{since}</time></span>
        <span className="c-l2">
          <b className="c-st-word" data-status="waiting">{context}</b>
          {question && <i>·</i>}<span className="cut">{question}</span>
          {children}
        </span>
      </span>
    </button>
  );
  return (
    <section className="st-hero" data-row={rowId} data-bad={error || undefined} aria-label={name}>
      <i className="s-lamp" aria-hidden="true" />
      <div className="st-who">
        {face && <span className="st-big">{face}</span>}
        <div className="st-grow">
          <h2>{heading}</h2>
          {context && <span className="st-dim">{context}</span>}
        </div>
        {since && <span className="st-state">{since}</span>}
      </div>
      <p className="st-ask">{question}</p>
      {children}
    </section>
  );
}
