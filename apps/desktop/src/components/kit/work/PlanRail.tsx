import type { ComponentProps } from "react";
import { PlanRail as View } from "@desk2/ui";
import { useTr } from "@/dc/useTr";

export function PlanRail(props: ComponentProps<typeof View>) {
  return <View {...props} tr={useTr()} />;
}
