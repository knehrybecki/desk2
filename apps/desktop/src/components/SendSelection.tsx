import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { matchesKeyEvent } from "@/lib/keys";
import { agentTargets, formatSelection, readDomSelection, type SelectionRef } from "@/lib/sendSelection";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

/** Send selected file or diff lines to an agent's prompt: the shortcut sends to the active (or first) agent, the context menu lets you pick. */
export function SendSelection({ locked }: { locked: boolean }) {
  const t = useT();
  const toast = useToast();
  const { sessions, activeSlug, layout } = useDesk();
  const [menu, setMenu] = useState<{ x: number; y: number; ref: SelectionRef } | null>(null);
  const targets = agentTargets(sessions, activeSlug);
  const label = (s: { agent: string; path: string }) => `${s.agent} · ${s.path.split(/[\\/]/).filter(Boolean).pop() ?? s.path}`;

  const send = useCallback(
    (ref: SelectionRef, target: { slug: string; agent: string; path: string }) => {
      setMenu(null);
      void api
        .pasteIntoSession(target.slug, formatSelection(ref))
        .then(() => toast(t("sel.sent", { ref: ref.start ? `${ref.path}:${ref.start}${ref.end !== ref.start ? `-${ref.end}` : ""}` : ref.path, agent: label(target) })))
        .catch((e) => toast(t("toast.failed", { e: String(e) })));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, toast],
  );

  useEffect(() => {
    if (locked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !matchesKeyEvent(e, "sendSelection", layout?.keys)) return;
      const ref = readDomSelection();
      if (!ref) return;
      e.preventDefault();
      const target = targets[0];
      if (target) send(ref, target);
      else toast(t("sel.noAgent"));
    };
    const onContext = (e: MouseEvent) => {
      const ref = readDomSelection();
      if (!ref || targets.length === 0) return;
      e.preventDefault();
      setMenu({ x: Math.min(e.clientX, window.innerWidth - 260), y: Math.min(e.clientY, window.innerHeight - 40 - targets.length * 32), ref });
    };
    const close = () => setMenu(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("mousedown", close);
    };
  }, [layout?.keys, locked, send, t, targets, toast]);

  if (!menu) return null;
  return (
    <div role="menu" aria-label={t("sel.send")} className="surface" onMouseDown={(e) => e.stopPropagation()}
      style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 90, minWidth: 240, padding: 6, borderRadius: 10, background: "var(--elevated)", border: "1px solid var(--hairline)", boxShadow: "var(--shadow-2xl)" }}>
      <div className="overline" style={{ padding: "4px 8px" }}>{t("sel.send")}</div>
      {targets.map((s) => (
        <button key={s.slug} role="menuitem" className="btn-ghost btn-sm" style={{ display: "block", width: "100%", textAlign: "left" }} onClick={() => send(menu.ref, s)}>
          {t("sel.to", { agent: label(s) })}
        </button>
      ))}
    </div>
  );
}
