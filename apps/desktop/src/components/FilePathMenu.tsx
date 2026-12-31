import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import { absolutePath } from "@/routes/reviewModel";

/** `file` is relative to `root`, with `/` as git writes it. */
export interface FileMenuAt { root: string; file: string; x: number; y: number }

/** The menu under the right button on a changed file: its path for the clipboard. */
export function FilePathMenu({ at, onClose }: { at: FileMenuAt; onClose: () => void }) {
  const tr = useTr();
  const toast = useToast();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector("button")?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close.current(); };
    const gone = () => close.current();
    document.addEventListener("pointerdown", away);
    window.addEventListener("blur", gone);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("blur", gone);
      before?.focus?.();
    };
  }, []);
  const copy = (text: string) => {
    onClose();
    copyText(text).then(() => toast(tr("Skopiowano do schowka.")), (e) => toast(tr("Błąd: {e}").replace("{e}", String(e))));
  };
  const items: [string, string][] = [
    [tr("Kopiuj ścieżkę absolutną"), absolutePath(at.root, at.file)],
    [tr("Kopiuj ścieżkę względną"), at.file],
  ];
  return createPortal(
    <div ref={box} className="menu" role="menu" aria-label={at.file}
      style={{ position: "fixed", left: Math.max(8, Math.min(at.x, window.innerWidth - 248)), top: Math.max(8, Math.min(at.y, window.innerHeight - 88)), zIndex: 85, minWidth: 240 }}
      onContextMenu={(e) => e.preventDefault()}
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
      {items.map(([label, text]) => <button key={label} type="button" role="menuitem" title={text} onClick={() => copy(text)}>{label}</button>)}
    </div>,
    // Inside the shell, which carries the colours of the theme.
    document.querySelector(".app2") ?? document.body,
  );
}
