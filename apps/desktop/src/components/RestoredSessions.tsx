import { useState } from "react";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Sessions a restart took (tmux gone). Each waits here, paused, with its saved
 * screen; nothing runs until the human clicks "Wznów" (or resumes all).
 */
export function RestoredSessions({ locked }: { locked: boolean }) {
  const t = useT();
  const toast = useToast();
  const { restored, resumeRestored, discardRestored } = useDesk();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [screen, setScreen] = useState<string>("");

  if (locked || restored.length === 0) return null;

  const run = (job: Promise<void>) => {
    setBusy(true);
    job.catch((e) => toast(t("toast.failed", { e: String(e) }))).finally(() => setBusy(false));
  };
  const toggle = (slug: string) => {
    if (open === slug) {
      setOpen(null);
      return;
    }
    setOpen(slug);
    setScreen("");
    void api.restoreScreen(slug).then((text) => setScreen(text ?? ""));
  };

  return (
    <div
      className="surface"
      role="region"
      aria-label={t("restore.title")}
      style={{
        position: "fixed",
        left: 16,
        bottom: 16,
        zIndex: 70,
        width: "min(520px, calc(100vw - 32px))",
        maxHeight: "70vh",
        overflow: "auto",
        padding: "14px 16px",
        borderRadius: 14,
        background: "var(--elevated)",
        border: "1px solid var(--hairline)",
        boxShadow: "var(--shadow-2xl)",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div className="between" style={{ gap: 8 }}>
        <span className="section">{t("restore.title")}</span>
        <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => run(resumeRestored(restored.map((r) => r.slug)))}>
          {t("restore.resumeAll")}
        </button>
      </div>
      <div className="caption muted">{t("restore.hint")}</div>
      {restored.map((r) => (
        <div key={r.slug} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="between" style={{ gap: 8 }}>
            <span style={{ minWidth: 0 }}>
              <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "block" }} title={r.path}>
                {folderName(r.path)} · {r.agent}
                {r.instance > 0 ? ` #${r.instance}` : ""}
              </span>
              <span className="caption muted">{r.resume ? t("restore.exact") : t("restore.fresh")}</span>
            </span>
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn-ghost btn-sm" onClick={() => toggle(r.slug)}>
                {open === r.slug ? t("restore.hideScreen") : t("restore.screen")}
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => run(discardRestored(r.slug))}>
                {t("restore.discard")}
              </button>
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => run(resumeRestored([r.slug]))}>
                {t("restore.resume")}
              </button>
            </span>
          </div>
          <pre
            className="muted mono"
            style={{
              fontSize: 11,
              lineHeight: "17px",
              margin: 0,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              maxHeight: open === r.slug ? 320 : 68,
              overflow: "auto",
              background: "var(--canvas)",
              padding: "8px 10px",
              borderRadius: 8,
              border: "1px solid var(--hairline)",
            }}
          >
            {open === r.slug ? screen || r.preview : r.preview}
          </pre>
        </div>
      ))}
    </div>
  );
}
