import type { ComponentProps } from "react";
import { WaitingList as View } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
export { type WaitingRow } from "@desk2/ui";

export function WaitingList(props: ComponentProps<typeof View>) {
  return <View {...props} tr={useTr()} />;
}
