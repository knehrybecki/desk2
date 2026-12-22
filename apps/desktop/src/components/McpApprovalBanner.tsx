import { useEffect, useState, type CSSProperties } from "react";
import type { McpPendingApproval } from "@desk2/protocol";
import { api } from "@/lib/api";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

/**
 * Global desktop approval banner for write actions requested by agents through
 * the local `desk` MCP server. Paired phones receive the exact same pending
 * request via `remote.rs` (`ListPermissions` / `AnswerPermission`).
 */
/** Banner box style: standalone it floats top right; `stacked` leaves placement to the column that holds it. */
export function bannerStyle(stacked: boolean): CSSProperties {
  return {
    ...(stacked ? { pointerEvents: "auto" as const } : { position: "fixed" as const, top: 16, right: 16, zIndex: 80, width: "min(460px, calc(100vw - 32px))" }),
    padding: "14px 16px",
    borderRadius: 14,
    background: "var(--elevated)",
    border: "1px solid var(--amber)",
    boxShadow: "var(--shadow-2xl)",
    display: "flex",
    flexDirection: "column",
    gap: 10,
  };
}

export function McpApprovalBanner({ locked, stacked = false }: { locked: boolean; stacked?: boolean }) {
  const t = useT();
  const toast = useToast();
  const [pending, setPending] = useState<McpPendingApproval[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let alive = true;
    const offs: (() => void)[] = [];
    void api.mcpPendingApprovals().then((list) => {
      if (alive) setPending(list);
    }).catch(() => {});
    void api.onMcpApproval((list) => {
      if (alive) setPending(list);
    }).then((off) => (alive ? offs.push(off) : off())).catch(() => {});
    void api.onMcpNotification((ev) => {
      if (alive) toast(`${ev.title}: ${ev.body}`);
    }).then((off) => (alive ? offs.push(off) : off())).catch(() => {});
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, [toast]);

  useEffect(() => {
    if (pending.length === 0) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [pending.length]);

  if (locked || pending.length === 0) return null;

  const current = pending[0];
  const remaining = Math.max(0, current.expiresAt - nowSec);
  const answer = (allow: boolean) => {
    setBusyId(current.id);
    void api
      .mcpAnswerApproval(current.id, allow)
      .catch((e) => toast(t("toast.failed", { e: String(e) })))
      .finally(() => setBusyId(null));
  };

  return (
    <div
      className="approve-bar amber-glow live-border is-amber surface"
      role="alertdialog"
      aria-label={t("mcp.approvalAria")}
      style={bannerStyle(stacked)}
    >
      <div className="between" style={{ gap: 8 }}>
        <span className="row section" style={{ gap: 8, minWidth: 0 }}>
          <span className="dot dot--amber live-dot" aria-hidden="true" />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {t("mcp.approvalTitle", { tool: `desk.${current.tool}` })}
          </span>
        </span>
        <span className="badge mono">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</span>
      </div>
      <div className="row wrap caption muted" style={{ gap: 8 }}>
        {/* A chat has no name here, only a random id. */}
        <span>{current.sessionSlug.startsWith("chat-") ? t("mcp.approvalFromChat", { agent: current.agent }) : t("mcp.approvalFrom", { agent: current.agent, session: current.sessionSlug })}</span>
        {pending.length > 1 && (
          <span className="badge mono">+{pending.length - 1}</span>
        )}
      </div>
      <pre
        className="muted mono"
        style={{
          fontSize: 11,
          lineHeight: "17px",
          margin: 0,
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          maxHeight: 200,
          overflow: "auto",
          background: "var(--canvas)",
          padding: "8px 10px",
          borderRadius: 8,
          border: "1px solid var(--hairline)",
        }}
      >
        {current.details}
      </pre>
      {current.inputTruncated && (
        <div className="caption t-amber">{t("mcp.approvalTruncated")}</div>
      )}
      <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
        <button
          type="button"
          className="btn-ghost btn-sm"
          disabled={busyId === current.id}
          onClick={() => answer(false)}
        >
          {t("mcp.deny")}
        </button>
        <button
          type="button"
          className="btn-primary btn-sm"
          disabled={busyId === current.id}
          onClick={() => answer(true)}
        >
          {t("mcp.approve")}
        </button>
      </div>
    </div>
  );
}
