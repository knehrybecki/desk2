import { useEffect, useState } from "react";
import { PanelLeft } from "lucide-react";
import { useTr } from "@/dc/useTr";

/**
 * The list beside a conversation in Rozmowy and Boty hides as the work tree in Sesje does (sessions.logic.ts):
 * `show` is the owner's choice, `drawer` says that the list lies open over a narrow screen, where it is hidden
 * at first. The width decides in rozmowa.css; a wide screen ignores `drawer`.
 */
export function useSideList() {
  const [state, setState] = useState({ show: true, drawer: false });
  useEffect(() => {
    const onShortcut = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== "sidebar") return;
      e.preventDefault();
      const el = document.querySelector("[data-side-list]");
      const shown = !!el && getComputedStyle(el).display !== "none";
      setState({ show: !shown, drawer: !shown });
    };
    window.addEventListener("desk-shortcut", onShortcut);
    return () => window.removeEventListener("desk-shortcut", onShortcut);
  }, []);
  return {
    ...state,
    hide: () => setState({ show: false, drawer: false }),
    open: () => setState({ show: true, drawer: true }),
    /** Something was chosen in the list: it no longer has to cover the conversation. */
    picked: () => setState((s) => ({ ...s, drawer: false })),
  };
}

/** Hides the list, or with `opens` brings it back; the second one shows only while the list is hidden or the screen narrow. */
export function SideListToggle({ list, opens = false }: { list: ReturnType<typeof useSideList>; opens?: boolean }) {
  const tr = useTr();
  const label = tr(opens ? "Pokaż listę" : "Ukryj listę");
  return (
    <button type="button" className={opens ? "icon-btn list-open" : "icon-btn"} data-hidden={opens ? !list.show : undefined} aria-label={label} title={label} onClick={opens ? list.open : list.hide}>
      <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
