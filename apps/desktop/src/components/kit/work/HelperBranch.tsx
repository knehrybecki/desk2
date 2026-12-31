import type { ComponentProps } from "react";
import { HelperBranch as View } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
export { type Helper, HELPERS_SHOWN } from "@desk2/ui";

export function HelperBranch(props: ComponentProps<typeof View>) {
  return <View {...props} tr={useTr()} />;
}
