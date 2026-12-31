import { usePrefs } from "@/state/prefs";
import { tokenCount } from "@/lib/contextReport";
import type { ComponentProps } from "react";
import { CondensedBar as View } from "@desk2/ui";
import { useTr } from "@/dc/useTr";

export function CondensedBar(props: ComponentProps<typeof View>) {
  const { lang } = usePrefs();
  return <View formatCount={(n) => tokenCount(n, lang)} {...props} tr={useTr()} />;
}
