import type { Layout } from "@desk2/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useTr } from "@/dc/useTr";
import type { ThreadMeta } from "@/lib/chatStore";
import { SCREEN_ROUTE } from "@/lib/nav";

/** Why a Manager gives no work: the owner switched Desk's tool server off. */
export function ToolsOffBar({ meta, layout }: { meta: ThreadMeta; layout: Pick<Layout, "mcpEnabled"> | null }) {
  const tr = useTr();
  const navigate = useNavigate();
  if (!meta.managerMode || meta.mirror || layout?.mcpEnabled !== false) return null;
  return (
    <div role="status" className="t-amber" style={{ flex: "none", display: "flex", alignItems: "center", gap: 12, padding: "8px 12px", fontSize: 12, borderBottom: "1px solid var(--hairline)" }}>
      <span style={{ flex: 1 }}>{tr("Serwer MCP „desk” jest wyłączony, więc Kierownik nie może zlecać zadań. Włącz go w Ustawienia → Orkiestracja, a narzędzia wrócą z następną wiadomością.")}</span>
      <button type="button" className="btn-ghost btn-sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "orchestration" } as never })}>{tr("Ustawienia orkiestracji")} →</button>
    </div>
  );
}
