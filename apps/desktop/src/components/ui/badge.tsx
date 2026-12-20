import * as React from "react";
import { cn } from "@/lib/utils";

// Mockup badges: .badge, .badge--accent, .badge--emerald, .badge--amber, .badge--grok, .badge--square.
type Variant = "default" | "outline" | "accent" | "info" | "success" | "warning" | "violet" | "destructive";

const CLASS: Record<Variant, string> = {
  default: "",
  outline: "",
  accent: "badge--accent",
  info: "badge--accent",
  success: "badge--emerald",
  warning: "badge--amber",
  violet: "badge--grok",
  destructive: "t-rose",
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: Variant;
  square?: boolean;
}

export function Badge({ className, variant = "default", square, ...props }: BadgeProps) {
  return <span className={cn("badge", CLASS[variant], square && "badge--square", className)} {...props} />;
}
