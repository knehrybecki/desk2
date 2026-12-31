import type { HTMLAttributes, ReactNode } from "react";

export type NoticeTone = "wait" | "bad" | "ok";

export interface NoticeCardProps extends HTMLAttributes<HTMLElement> {
  tone: NoticeTone;
  name: ReactNode;
  place?: ReactNode;
  face?: ReactNode;
  age?: ReactNode;
  tools?: ReactNode;
  footer?: ReactNode;
  leaving?: boolean;
}

export function NoticeCard({ tone, name, place, face, age, tools, footer, children, leaving, ...props }: NoticeCardProps) {
  const Card = leaving ? "div" : "article";
  return (
    <Card className="surface nz" data-tone={tone} role={leaving ? undefined : tone === "wait" ? "alert" : "status"} {...props}>
      <i className="nz-lamp" aria-hidden="true" />
      <div className="nz-head">
        {face}
        <div className="nz-who">
          <strong className="cut">{name}</strong>
          {place != null && <span className="muted cut">{place}</span>}
        </div>
        {age}
        {tools && <span className="nz-tools">{tools}</span>}
      </div>
      <div className="nz-body">{children}</div>
      {footer}
    </Card>
  );
}
