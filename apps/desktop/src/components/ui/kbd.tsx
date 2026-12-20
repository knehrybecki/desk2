import * as React from "react";
import { cn } from "@/lib/utils";
import { fmtKey } from "@/lib/platform";

/** .kbd: shortcut hint. Pass mockup chords ("⌘P"); they are shown as Ctrl+Shift+P outside macOS. */
export function Kbd({ chord, className, ...props }: { chord: string } & React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn("kbd", className)} {...props}>
      {fmtKey(chord)}
    </span>
  );
}
