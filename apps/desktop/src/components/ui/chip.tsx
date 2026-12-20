import * as React from "react";
import { cn } from "@/lib/utils";

/** .chip: a mono pill; renders a button when it has an onClick. */
export function Chip({ className, onClick, children, ...props }: React.HTMLAttributes<HTMLElement>) {
  if (onClick) {
    return (
      <button type="button" className={cn("chip", className)} onClick={onClick} {...(props as object)}>
        {children}
      </button>
    );
  }
  return (
    <span className={cn("chip", className)} {...props}>
      {children}
    </span>
  );
}
