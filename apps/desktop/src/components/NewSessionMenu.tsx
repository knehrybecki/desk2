import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { MessageSquare, Terminal } from "lucide-react";
import type { TileView } from "@/lib/tileChat";
import { useTr } from "@/dc/useTr";

const GAP = 4;
const EDGE = 8;

/** Under "+" of a project: is the new session a chat or a terminal, and should "+" ask next time. */
export function NewSessionMenu({ button, saved, onPick, onClose }: {
  button: HTMLElement;
  saved: TileView | null;
  onPick: (view: TileView, remember: boolean) => void;
  onClose: () => void;
}) {
  const tr = useTr();
  const box = useRef<HTMLDivElement>(null);
  const [remember, setRemember] = useState(saved !== null);
  const [at, setAt] = useState({ left: 0, top: 0 });
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const from = button.getBoundingClientRect();
    const { width, height } = box.current!.getBoundingClientRect();
    const below = from.bottom + GAP;
    setAt({
      left: Math.max(EDGE, Math.min(from.right - width, window.innerWidth - width - EDGE)),
      top: below + height > window.innerHeight - EDGE ? Math.max(EDGE, from.top - GAP - height) : below,
    });
    box.current!.querySelector<HTMLElement>(`[data-view="${saved ?? "chat"}"]`)?.focus();
  }, [button, saved]);

  useEffect(() => {
    const away = (e: Event) => { if (!(e.target instanceof Node && box.current?.contains(e.target))) close.current(); };
    const leave = () => close.current();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("wheel", away, { capture: true, passive: true });
    window.addEventListener("resize", leave);
    window.addEventListener("blur", leave);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("wheel", away, true);
      window.removeEventListener("resize", leave);
      window.removeEventListener("blur", leave);
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    // Shortcuts of the screen below wait until the question is answered.
    e.stopPropagation();
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : e.key === "Tab" ? (e.shiftKey ? -1 : 1) : 0;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      button.focus();
    } else if (step) {
      e.preventDefault();
      const all = [...box.current!.querySelectorAll<HTMLElement>("button, input")];
      all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length].focus();
    }
  };

  return createPortal(
    <div ref={box} className="se-ctx-layer" style={at} role="dialog" aria-label={tr("Nowa sesja")} onKeyDown={onKeyDown}>
      <div className="se-ctx-menu">
        <div className="se-ctx-head"><span className="se-ctx-head-name">{tr("Nowa sesja")}</span></div>
        <button type="button" className="se-ctx-item" data-view="chat" onClick={() => onPick("chat", remember)}>
          <MessageSquare size={14} strokeWidth={1.8} className="se-ctx-ico" aria-hidden />{tr("Czat")}
        </button>
        <button type="button" className="se-ctx-item" data-view="term" onClick={() => onPick("term", remember)}>
          <Terminal size={14} strokeWidth={1.8} className="se-ctx-ico" aria-hidden />{tr("Terminal (CLI)")}
        </button>
        <div className="se-ctx-sep" role="separator" />
        <label className="check se-new-keep"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />{tr("Zapamiętaj wybór")}</label>
        <p className="se-new-hint">{tr("Shift i kliknięcie + zapyta znowu.")}</p>
      </div>
    </div>,
    document.body,
  );
}
