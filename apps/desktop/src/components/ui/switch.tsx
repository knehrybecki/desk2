import { cn } from "@/lib/utils";

/** Toggle (.switch, role=switch). */
export function Switch({
  checked,
  onChange,
  label,
  className,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      className={cn("switch", className)}
      onClick={() => onChange(!checked)}
    />
  );
}
