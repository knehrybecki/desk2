import type { ReactNode } from "react";
import { ToastProvider as Provider } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
export { type ToastTone, type ToastAction, useToast, toastTone } from "@desk2/ui";

export function ToastProvider({ children }: { children: ReactNode }) {
  return <Provider tr={useTr()}>{children}</Provider>;
}
