import type { HTMLAttributes } from "react";
import { avatarToneStyle } from "./AgentAvatar";

export function BranchThread({ as: Container = "div", className, ...props }: HTMLAttributes<HTMLElement> & {
  as?: "div" | "section";
}) {
  return <Container className={className} data-branch-thread="" {...props} />;
}

export interface ThreadRowProps extends HTMLAttributes<HTMLElement> {
  variant?: "row" | "session" | "conversation" | "compact" | "helper";
  depth?: number;
  more?: boolean;
  status?: string;
  active?: boolean;
  agent?: string;
  disabled?: boolean;
}

/** Rows share the same light. A session may also contain separate controls next to the main button. */
export function ThreadRow({ variant = "row", className, depth, more, status, active, agent, style, children, ...props }: ThreadRowProps) {
  const tone = agent ? { ...avatarToneStyle(agent), ...style } : style;
  const data = { "data-depth": depth, "data-more": more, "data-status": status, style: tone };
  if (variant === "compact" || variant === "helper") {
    return (
      <button type="button" className={className ?? (variant === "compact" ? "c-kid" : "se-helper row")}
        data-active={active} {...data} {...props}>{children}</button>
    );
  }
  if (variant === "conversation") {
    return <div className={className ?? "conv c-row"} data-active={active} {...data} {...props}>{children}</div>;
  }
  if (variant === "session") {
    return <div className={className ?? "se-item-row"} {...data} {...props}>{children}</div>;
  }
  const Tag = props.onClick ? "button" : "div";
  return (
    <div className="se-item-row" {...data} data-depth={depth ?? 0}
      data-rails={more && depth ? String(depth - 1) : undefined}>
      <Tag className={["se-item row", className].filter(Boolean).join(" ")}
        type={Tag === "button" ? "button" : undefined} aria-current={active} {...props}>{children}</Tag>
    </div>
  );
}
