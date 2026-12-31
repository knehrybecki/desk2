import type { ComponentProps } from "react";
import { ConsentCard as View } from "@desk2/ui";
import { DiffLine } from "@/components/chat/DiffLines";
import type { DiffRow } from "@/lib/answerParts";
import { useTr } from "@/dc/useTr";
export { ConsentAnswer } from "@desk2/ui";

type Props = Omit<ComponentProps<typeof View>, "change"> & { change?: { path: string; rows: DiffRow[] } | null };

export function ConsentCard({ change, ...props }: Props) {
  const tr = useTr();
  const lines = change && { path: change.path, rows: change.rows.map((row, i) => <DiffLine key={i} row={row} path={change.path} numbers={[]} />) };
  return <View {...props} tr={tr} change={lines} />;
}
