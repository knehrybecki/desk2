import { useNavigate } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { ViewMenu as Menu } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
import { SCREEN_ROUTE } from "@/lib/nav";
import type { OptionTab } from "@/lib/optionTabs";

export function ViewMenu({ tab, ...props }: ComponentProps<typeof Menu> & { tab?: OptionTab }) {
  const tr = useTr();
  const navigate = useNavigate();
  return <Menu {...props} shortLabel={tr("Widok")} onSettings={() => {
    void navigate({ to: SCREEN_ROUTE.opcje, ...(tab && { search: { tab } as never }) });
  }} />;
}
