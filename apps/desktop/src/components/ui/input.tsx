import * as React from "react";
import { cn } from "@/lib/utils";

// Mockup text field: .field (and label.lbl for the label wrapper).
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn("field", className)} {...props} />,
);
Input.displayName = "Input";

export const Field = Input;

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => <textarea ref={ref} className={cn("field", className)} {...props} />,
);
Textarea.displayName = "Textarea";

/** label.lbl: a muted caption stacked above its control. */
export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("lbl", className)} {...props} />;
}

/** .check: checkbox or radio with its text. */
export function Check({ className, children, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={cn("check", className)}>
      <input type="checkbox" {...props} />
      {children}
    </label>
  );
}
