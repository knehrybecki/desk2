import type { ComponentProps } from "react";
import { WorkTrail as View } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
export { type TrailItem, type TrailStep } from "@desk2/ui";

export function WorkTrail(props: ComponentProps<typeof View>) {
  return <View {...props} tr={useTr()} />;
}
