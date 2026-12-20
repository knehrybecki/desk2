import { cn } from "@/lib/utils";

export interface SegOption<T extends string> {
  id: T;
  label: React.ReactNode;
}

/** Segmented control (.seg): one pressed button at a time. */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (id: T) => void;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("seg", className)} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
