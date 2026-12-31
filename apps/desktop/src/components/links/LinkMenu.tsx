import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Copy, ExternalLink, PanelRight, Plus, SlidersHorizontal } from "lucide-react";
import { api, isTauriRuntime } from "@/lib/api";
import { agentOpened, closeLinkMenu, openBeside, openInSystemBrowser, setLinkErrorHandler, setSystemBrowser, useLinks } from "@/lib/links";
import { DESK_SESSION, nativeBrowser } from "@/lib/nativeBrowser";
import { SCREEN_ROUTE } from "@/lib/nav";
import { isMac } from "@/lib/platform";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import "./links.css";

const EDGE = 8;

/** The menu of a web link in a chat or a terminal: where should the page open? */
export function LinkMenu({ locked }: { locked: boolean }) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const { layout } = useDesk();
  const { menu, host } = useLinks();
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const mac = isMac();

  useEffect(() => setSystemBrowser(layout?.browser || undefined), [layout?.browser]);
  useEffect(() => setLinkErrorHandler((e) => toast(t("link.failed", { e }))), [t, toast]);
  // Pages agents open and files pages save, in every browser of the app.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const listening = [
      nativeBrowser.onAgentPage((page) => {
        // Session and bot browsers follow their own agent tabs in Rust (`browser_tool::Worker::take`).
        if (agentOpened(page) && page.session === DESK_SESSION) void nativeBrowser.follow(page.tab).catch(() => {});
      }),
      nativeBrowser.onDownload(({ path, ok }) => {
        if (ok === null) return;
        const name = path.split("/").pop() || path;
        if (ok) toast(t("link.downloaded", { name }), t(isMac() ? "files.revealFinder" : "platform.reveal"), () => void api.revealPath(path).catch((e) => toast(String(e))));
        else toast(t("link.downloadFailed", { name }));
      }),
    ];
    return () => listening.forEach((off) => void off.then((fn) => fn()));
  }, [t, toast]);
  useEffect(() => {
    if (locked) closeLinkMenu();
  }, [locked]);

  // Beside the pointer, moved back inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu || !el) return setAt(null);
    const below = menu.y + 10;
    setAt({
      left: Math.max(EDGE, Math.min(menu.x, window.innerWidth - el.offsetWidth - EDGE)),
      top: below + el.offsetHeight + EDGE > window.innerHeight ? Math.max(EDGE, menu.y - el.offsetHeight - 10) : below,
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus({ preventScroll: true });
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeLinkMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [])];
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) items[(items.indexOf(document.activeElement as HTMLElement) + step + items.length) % items.length]?.focus();
      else if (e.key === "Escape") {
        closeLinkMenu();
        before?.focus?.({ preventScroll: true });
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", closeLinkMenu);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", closeLinkMenu);
    };
  }, [menu]);

  if (!menu || locked) return null;
  const { url } = menu;
  const pick = (run: () => unknown) => () => {
    closeLinkMenu();
    void run();
  };
  const copy = async () => {
    try {
      if (isTauriRuntime()) await (await import("@tauri-apps/plugin-clipboard-manager")).writeText(url);
      else await navigator.clipboard.writeText(url);
      toast(t("ctx.copied"));
    } catch (e) {
      toast(t("link.failed", { e: String(e) }));
    }
  };
  const openTab = async () => {
    try {
      if (isTauriRuntime()) await nativeBrowser.open(url);
      await navigate({ to: SCREEN_ROUTE.przegladarka });
    } catch (e) {
      toast(t("link.failed", { e: String(e) }));
    }
  };

  return (
    <div ref={ref} className="menu link-menu" role="menu" aria-label={t("link.menu")} style={at ?? { left: menu.x, top: menu.y, opacity: 0 }}>
      <div className="link-menu-head">
        <span className="mono clip" title={url}>{url}</span>
        <button type="button" className="icon-btn" title={t("link.copy")} aria-label={t("link.copy")} onClick={pick(copy)}><Copy size={14} /></button>
        <button type="button" className="icon-btn" title={t("link.settings")} aria-label={t("link.settings")}
          onClick={pick(() => navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "browser" } as never }))}><SlidersHorizontal size={14} /></button>
      </div>
      <div className="sep" />
      {host && (
        <button type="button" role="menuitem" onClick={pick(() => openBeside(url))}>
          <span className="link-menu-row"><PanelRight size={15} />{t("link.beside")}</span>
          <span className="kbd">{t(mac ? "link.keyBesideMac" : "link.keyBeside")}</span>
        </button>
      )}
      <button type="button" role="menuitem" onClick={pick(() => openInSystemBrowser(url))}>
        <span className="link-menu-row"><ExternalLink size={15} />{t("link.system")}</span>
        <span className="kbd">{t(mac ? "link.keySystemMac" : "link.keySystem")}</span>
      </button>
      <button type="button" role="menuitem" onClick={pick(openTab)}>
        <span className="link-menu-row"><Plus size={15} />{t("link.tab")}</span>
      </button>
    </div>
  );
}
