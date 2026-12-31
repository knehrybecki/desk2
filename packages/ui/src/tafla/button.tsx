import * as React from "react";
import { cn } from "../utils";

// Tafla buttons (styles/kit-coss.css): .btn-primary, .btn-ghost, .btn-quiet, .btn-danger-solid, .btn-sm, .icon-btn.
// The shadcn-style variant names are kept so screens that are not redesigned yet still compile.
type Variant =
  | "primary"
  | "default"
  | "secondary"
  | "outline"
  | "ghost"
  | "quiet"
  | "destructive"
  | "destructive-solid";
type Size = "default" | "sm" | "xs" | "icon";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** Disables the button without dimming it and shows the spinning progress arc. */
  busy?: boolean;
  /** Shows the brief green confirmation tick. */
  done?: boolean;
}

export function ButtonSpinner() {
  return (
    <span className="btn-spin" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12a9 9 0 1 1-6.219-8.56" />
      </svg>
    </span>
  );
}

export function ButtonCheck() {
  return (
    <span className="btn-ok" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="m5 12.5 4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

export function buttonClass(variant: Variant = "secondary", size: Size = "default"): string {
  if (size === "icon") return "icon-btn";
  const kind =
    variant === "primary" || variant === "default"
      ? "btn-primary"
      : variant === "quiet"
        ? "btn-quiet"
        : variant === "destructive-solid"
          ? "btn-danger-solid"
          : "btn-ghost";
  return cn(
    kind,
    variant === "destructive" && "t-rose",
    (size === "sm" || size === "xs") && "btn-sm",
  );
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", busy, done, disabled, children, ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled || busy}
      data-busy={busy ? "true" : undefined}
      data-done={!busy && done ? "true" : undefined}
      className={cn(buttonClass(variant, size), className)}
      {...props}
    >
      {busy ? <ButtonSpinner /> : done ? <ButtonCheck /> : null}
      {size === "icon" && (busy || done) ? null : children}
    </button>
  ),
);
Button.displayName = "Button";

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  busy?: boolean;
  done?: boolean;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ className, type = "button", busy, done, disabled, children, ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      disabled={disabled || busy}
      data-busy={busy ? "true" : undefined}
      data-done={!busy && done ? "true" : undefined}
      className={cn("icon-btn", className)}
      {...props}
    >
      {busy ? <ButtonSpinner /> : done ? <ButtonCheck /> : children}
    </button>
  ),
);
IconButton.displayName = "IconButton";
