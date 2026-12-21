import { useState } from "react";
import { Play, RotateCcw, Terminal, X } from "lucide-react";
import { api } from "@/lib/api";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function agentLabel(agent: string): string {
  const low = agent.toLowerCase();
  if (low === "shell") return "Terminal";
  if (low === "claude") return "Claude";
  if (low === "codex") return "Codex";
  if (low === "gemini") return "Gemini";
  return agent;
}

function cleanTerminalPreview(raw: string): string {
  return raw
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/tmux\s+\d[\d.a-z;>|]*/gi, "")
    .replace(/[0-9]+;[0-9]+;[0-9]+M/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Compact floating card for sessions interrupted by a restart.
 * Keeps raw terminal output hidden unless explicitly expanded and provides 1-click "Odrzuć wszystkie".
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

  const discardAll = () => {
    run(
      Promise.all(restored.map((r) => discardRestored(r.slug))).then(() => undefined),
    );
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
        right: 18,
        bottom: 18,
        zIndex: 70,
        width: "min(410px, calc(100vw - 32px))",
        maxHeight: "48vh",
        overflow: "auto",
        padding: "12px 14px",
        borderRadius: 16,
        background: "var(--elevated)",
        border: "1px solid var(--hairline)",
        boxShadow: "var(--shadow-2xl)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div className="between" style={{ gap: 8, alignItems: "center" }}>
        <span className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13 }}>
          <RotateCcw size={13} aria-hidden="true" />
          <span>Przerwane sesje ({restored.length})</span>
        </span>
        <span className="row" style={{ gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="btn-ghost btn-sm"
            style={{ whiteSpace: "nowrap" }}
            disabled={busy}
            onClick={discardAll}
          >
            Odrzuć wszystkie
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            style={{ whiteSpace: "nowrap" }}
            disabled={busy}
            onClick={() => run(resumeRestored(restored.map((r) => r.slug)))}
          >
            Wznów
          </button>
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {restored.map((r) => {
          const isOpen = open === r.slug;
          const previewText = cleanTerminalPreview(isOpen ? screen || r.preview : r.preview);
          return (
            <div
              key={r.slug}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                padding: "7px 10px",
                borderRadius: 10,
                background: "var(--canvas)",
                border: "1px solid var(--hairline)",
              }}
            >
              <div className="between" style={{ gap: 8, alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => toggle(r.slug)}
                  title="Kliknij, aby podejrzeć ostatni ekran"
                  style={{
                    minWidth: 0,
                    flex: "1 1 auto",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    color: "inherit",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <Terminal size={13} className="muted" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12.5 }}>
                    <b>{folderName(r.path)}</b>{" "}
                    <span className="muted">· {agentLabel(r.agent)}</span>
                  </span>
                </button>
                <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    disabled={busy}
                    title={t("restore.resume")}
                    aria-label={t("restore.resume")}
                    onClick={() => run(resumeRestored([r.slug]))}
                  >
                    <Play size={12} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    disabled={busy}
                    title={t("restore.discard")}
                    aria-label={t("restore.discard")}
                    onClick={() => run(discardRestored(r.slug))}
                  >
                    <X size={13} />
                  </button>
                </span>
              </div>
              {isOpen && (
                <pre
                  className="muted mono"
                  style={{
                    fontSize: 11,
                    lineHeight: "16px",
                    margin: 0,
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    maxHeight: 160,
                    overflow: "auto",
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: "rgba(0,0,0,0.22)",
                  }}
                >
                  {previewText || "Brak zapisanego tekstu ekranu."}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
