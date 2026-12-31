import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";

export function DayThread({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <main className={["st-col", className].filter(Boolean).join(" ")} {...props} />;
}

export function DaySection({ className, children, heading, ...props }: HTMLAttributes<HTMLElement> & { heading?: ReactNode }) {
  return (
    <section className={["st-sec", className].filter(Boolean).join(" ")} {...props}>
      {heading && <DayHeading>{heading}</DayHeading>}
      {children}
    </section>
  );
}

export function DayList(props: HTMLAttributes<HTMLDivElement>) {
  return <div className="st-list" {...props} />;
}

export function DayRow({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={["st-row", className].filter(Boolean).join(" ")} {...props} />;
}

export function DayHeading({ children, link, onLink, dot }: { children: ReactNode; link?: string; onLink?: () => void; dot?: "work" | "wait" | "bad" | "done" }) {
  return (
    <div className="st-head">
      {dot && <i className="s-dot" data-st={dot} aria-hidden="true" />}
      <h2>{children}</h2>
      {link && <button type="button" className="st-b is-text" onClick={onLink}>{link}</button>}
    </div>
  );
}
