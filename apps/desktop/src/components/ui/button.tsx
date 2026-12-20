import * as React from "react";
import { cn } from "@/lib/utils";

// Mockup buttons (desk-proto.css): .btn-primary, .btn-ghost, .btn-sm, .icon-btn.
// The shadcn-style variant names are kept so screens that are not redesigned yet still compile.
type Variant = "primary" | "default" | "secondary" | "outline" | "ghost" | "destructive";
type Size = "default" | "sm" | "xs" | "icon";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export function buttonClass(variant: Variant = "secondary", size: Size = "default"): string {
  if (size === "icon") return "icon-btn";
  return cn(
    variant === "primary" || variant === "default" ? "btn-primary" : "btn-ghost",
    variant === "destructive" && "t-rose",
    (size === "sm" || size === "xs") && "btn-sm",
  );
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", ...props }, ref) => (
    <button ref={ref} type={type} className={cn(buttonClass(variant, size), className)} {...props} />
  ),
);
Button.displayName = "Button";

export const IconButton = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
  ({ className, type = "button", ...props }, ref) => (
    <button ref={ref} type={type} className={cn("icon-btn", className)} {...props} />
  ),
);
IconButton.displayName = "IconButton";
