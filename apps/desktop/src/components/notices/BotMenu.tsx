import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTr } from "@/dc/useTr";

/** The right click on a bot of the list. */
export function BotMenu({ at, unread, muted, onOpen, onRead, onMute, onClose }: {
  at: { x: number; y: number };
  unread: boolean;
  muted: boolean;
  onOpen: () => void;
  onRead: (read: boolean) => void;
  onMute: (on: boolean) => void;
  onClose: () => void;
}) {
  const tr = useTr();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector("button")?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close.current(); };
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      before?.focus?.();
    };
  }, []);
  const items: [string, () => void][] = [
    [tr("Otwórz"), onOpen],
    [unread ? tr("Oznacz jako przeczytane") : tr("Oznacz jako nieprzeczytane"), () => onRead(unread)],
    [muted ? tr("Włącz powiadomienia") : tr("Wycisz powiadomienia"), () => onMute(!muted)],
  ];
  // Its row stands low in a short window.
  const top = Math.min(at.y, Math.max(8, window.innerHeight - 120));
  return createPortal(
    <div ref={box} className="menu" role="menu" aria-label={tr("Powiadomienia")} style={{ position: "fixed", left: at.x, top, zIndex: 85, minWidth: 220 }}
      onKeyDown={(e) => {
        const all = [...box.current!.querySelectorAll("button")];
        const now = all.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape" || e.key === "Tab") onClose();
        else if (e.key === "ArrowDown") all[(now + 1) % all.length].focus();
        else if (e.key === "ArrowUp") all[(now + all.length - 1) % all.length].focus();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}>
      {items.map(([label, run]) => <button key={label} type="button" role="menuitem" onClick={() => { onClose(); run(); }}>{label}</button>)}
    </div>,
    // Inside the shell, which carries the colours of the theme.
    document.querySelector(".app2") ?? document.body,
  );
}
