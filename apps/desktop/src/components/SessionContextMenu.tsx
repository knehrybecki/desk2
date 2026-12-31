import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { isMac } from "@/lib/platform";
import { createPortal } from "react-dom";
import {
  AppWindow,
  Bell,
  BellOff,
  Bot as BotIcon,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  Code2,
  Copy,
  Eye,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Hash,
  Mail,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Play,
  Tag,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { Bot, Layout } from "@desk2/protocol";
import { PROJECT_ICONS, usualIcon } from "@/lib/projectIcons";
import { hexColor, PROJECT_COLOR_ORDER, PROJECT_COLORS, projectColor } from "@/lib/projectView";
import {
  contextMenuItems,
  type ContextMenuItem,
  type ContextTarget,
} from "@/lib/contextMenu";
import type { MessageKey } from "@/i18n";
import type { TFn } from "@/state/prefs";

const STATUS_KEYS: Record<string, MessageKey> = {
  todo: "ctx.status.todo",
  doing: "ctx.status.doing",
  review: "ctx.status.review",
  done: "ctx.status.done",
  clearStatus: "ctx.status.clear",
};

const ACTION_KEYS: Record<string, MessageKey> = {
  closeBrowser: "link.close",
  sleep: "ctx.sleep",
  wake: "ctx.wake",
  unread: "ctx.unread",
  read: "ctx.read",
  mute: "ctx.mute",
  unmute: "ctx.unmute",
  remove: "ctx.remove",
  close: "ctx.close",
  edit: "ctx.edit",
  pin: "ctx.pin",
  unpin: "ctx.unpin",
  newWindow: "ctx.newWindow",
  openFinder: "ctx.openFinder",
  openEditor: "ctx.openEditor",
  openTerminal: "ctx.openTerminal",
  copyPath: "ctx.copyPath",
  copyBranch: "ctx.copyBranch",
  copySessionId: "ctx.copySessionId",
  groupNew: "ctx.groupNew",
  groupRemove: "ctx.groupRemove",
};

const SUBMENU_KEYS: Record<string, MessageKey> = {
  status: "ctx.status",
  handToBot: "ctx.handToBot",
  openIn: "ctx.openIn",
  copy: "ctx.copy",
  group: "ctx.group",
};

export interface SessionMenuState {
  target: ContextTarget;
  x: number;
  y: number;
  fromKeyboard: boolean;
  restore: HTMLElement | null;
}

interface Props {
  menu: SessionMenuState | null;
  layout: Layout;
  bots: Bot[];
  /** The browser stands beside the sessions now. */
  browserOpen?: boolean;
  t: TFn;
  onClose: () => void;
  onAction: (id: string, target: ContextTarget) => void;
}

function itemLabel(id: string, submenu: string | undefined, layout: Layout, bots: Bot[], t: TFn): string {
  if (submenu && SUBMENU_KEYS[submenu]) return t(SUBMENU_KEYS[submenu]);
  if (STATUS_KEYS[id]) return t(STATUS_KEYS[id]);
  if (id === "openFinder" && !isMac()) return t("platform.folder");
  if (ACTION_KEYS[id]) return t(ACTION_KEYS[id]);
  return layout.projectGroups?.find((group) => group.id === id)?.name
    ?? bots.find((bot) => bot.id === id)?.name
    ?? id;
}

function ItemIcon({ id, submenu }: { id: string; submenu?: string }) {
  const key = submenu ?? id;
  const props = { size: 14, strokeWidth: 1.8, className: "se-ctx-ico", "aria-hidden": true as const };
  switch (key) {
    case "sleep": return <Moon {...props} />;
    case "wake": return <Play {...props} />;
    case "unread": return <Mail {...props} />;
    case "read": return <CheckCheck {...props} />;
    case "mute": return <BellOff {...props} />;
    case "unmute": return <Bell {...props} />;
    case "remove": return <Trash2 {...props} />;
    case "close": return <X {...props} />;
    case "edit": return <Pencil {...props} />;
    case "pin": return <Pin {...props} />;
    case "unpin": return <PinOff {...props} />;
    case "status": return <Tag {...props} />;
    case "todo": return <Circle {...props} />;
    case "doing": return <CircleDot {...props} />;
    case "review": return <Eye {...props} />;
    case "done": return <CheckCircle2 {...props} />;
    case "clearStatus": return <X {...props} />;
    case "handToBot": return <BotIcon {...props} />;
    case "newWindow": return <AppWindow {...props} />;
    case "openIn": return <ExternalLink {...props} />;
    case "openFinder": return <FolderOpen {...props} />;
    case "openEditor": return <Code2 {...props} />;
    case "openTerminal": return <Terminal {...props} />;
    case "copy": return <Copy {...props} />;
    case "copyPath": return <Folder {...props} />;
    case "copyBranch": return <GitBranch {...props} />;
    case "copySessionId": return <Hash {...props} />;
    case "group": return <Folder {...props} />;
    case "groupNew": return <FolderPlus {...props} />;
    case "groupRemove":
    case "closeBrowser": return <X {...props} />;
    default: return <Folder {...props} />;
  }
}

/** Moves `remove` of a project, or `close` of a session, to the very bottom after a divider for clear macOS/Orca ergonomics. */
function organizeForDisplay(items: ContextMenuItem[]): ContextMenuItem[] {
  let removeItem: ContextMenuItem | null = null;
  const out: ContextMenuItem[] = [];
  for (const item of items) {
    if (item.kind === "action" && (item.id === "remove" || item.id === "close")) {
      removeItem = item;
      continue;
    }
    if (item.kind === "separator" && (out.length === 0 || out[out.length - 1]?.kind === "separator")) {
      continue;
    }
    out.push(item);
  }
  while (out.length && out[out.length - 1]?.kind === "separator") out.pop();
  if (removeItem) {
    if (out.length) out.push({ kind: "separator" });
    out.push(removeItem);
  }
  return out;
}

function clamp(x: number, y: number, width: number, height: number): { left: number; top: number } {
  const pad = 10;
  return {
    left: Math.max(pad, Math.min(x, window.innerWidth - width - pad)),
    top: Math.max(pad, Math.min(y, window.innerHeight - height - pad)),
  };
}

function SubmenuPopover({
  anchorEl,
  items,
  layout,
  bots,
  t,
  labelledBy,
  onAction,
}: {
  anchorEl: HTMLElement | null;
  items: ContextMenuItem[];
  layout: Layout;
  bots: Bot[];
  t: TFn;
  labelledBy: string;
  onAction: (id: string) => void;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const [flipLeft, setFlipLeft] = useState(false);
  const [shiftY, setShiftY] = useState(0);

  useLayoutEffect(() => {
    const anchor = anchorEl?.getBoundingClientRect();
    const pop = popRef.current?.getBoundingClientRect();
    if (!anchor || !pop) return;
    setFlipLeft(anchor.right + pop.width + 12 > window.innerWidth);
    const overflowBottom = anchor.top + pop.height + 10 - window.innerHeight;
    setShiftY(overflowBottom > 0 ? -Math.min(overflowBottom, anchor.top - 10) : 0);
  }, [anchorEl, items.length]);

  return (
    <div
      ref={popRef}
      className="se-ctx-sub-pop"
      data-side={flipLeft ? "left" : "right"}
      style={shiftY ? { top: shiftY } : undefined}
    >
      <MenuList
        items={items}
        layout={layout}
        bots={bots}
        t={t}
        labelledBy={labelledBy}
        onAction={onAction}
        autoFocus={false}
        isSubmenu
      />
    </div>
  );
}

function MenuList({
  items,
  layout,
  bots,
  t,
  labelledBy,
  onAction,
  autoFocus,
  header,
  isSubmenu = false,
}: {
  items: ContextMenuItem[];
  layout: Layout;
  bots: Bot[];
  t: TFn;
  labelledBy: string;
  onAction: (id: string) => void;
  autoFocus: boolean;
  header?: { name: string; meta?: string | null };
  isSubmenu?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [subAnchor, setSubAnchor] = useState<HTMLElement | null>(null);

  const buttons = () => [
    ...(ref.current?.querySelectorAll<HTMLButtonElement>(":scope > button, :scope > .se-ctx-sub > button") ?? []),
  ];

  useEffect(() => {
    if (!autoFocus) return;
    buttons()[0]?.focus();
  }, [autoFocus]);

  const move = (delta: number) => {
    const list = buttons();
    if (!list.length) return;
    const index = list.findIndex((button) => button === document.activeElement);
    const next = list[(index + delta + list.length) % list.length] ?? list[0];
    next.focus();
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-labelledby={labelledBy}
      className={`se-ctx-menu${isSubmenu ? " is-sub" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
        else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
        else if (event.key === "Home") { event.preventDefault(); buttons()[0]?.focus(); }
        else if (event.key === "End") { event.preventDefault(); buttons().at(-1)?.focus(); }
        else if (event.key === "ArrowRight") {
          const current = document.activeElement as HTMLElement | null;
          const submenu = current?.dataset.submenu;
          if (submenu) {
            event.preventDefault();
            setOpenSub(submenu);
            setSubAnchor(current);
            queueMicrotask(() => {
              current.parentElement?.querySelector<HTMLButtonElement>(".se-ctx-sub-pop button")?.focus();
            });
          }
        } else if ((event.key === "ArrowLeft" || event.key === "Escape") && openSub) {
          event.preventDefault();
          event.stopPropagation();
          const trigger = ref.current?.querySelector<HTMLButtonElement>(`[data-submenu="${openSub}"]`);
          setOpenSub(null);
          setSubAnchor(null);
          trigger?.focus();
        }
      }}
    >
      {header && (
        <div className="se-ctx-head">
          <span className="se-ctx-head-name">{header.name}</span>
          {header.meta && <span className="se-ctx-head-meta">{header.meta}</span>}
        </div>
      )}
      {items.map((item, index) => {
        if (item.kind === "separator") return <div key={`sep-${index}`} className="se-ctx-sep" role="separator" />;
        if (item.kind === "submenu") {
          const open = openSub === item.submenu;
          return (
            <div
              key={item.submenu}
              className="se-ctx-sub"
              onMouseEnter={(e) => {
                setOpenSub(item.submenu);
                setSubAnchor(e.currentTarget);
              }}
              onMouseLeave={() => {
                setOpenSub((cur) => (cur === item.submenu ? null : cur));
              }}
            >
              <button
                type="button"
                role="menuitem"
                className={`se-ctx-item${open ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={open}
                data-submenu={item.submenu}
                onClick={(e) => {
                  setOpenSub((cur) => (cur === item.submenu ? null : item.submenu));
                  setSubAnchor(e.currentTarget.parentElement);
                }}
              >
                <ItemIcon id={item.submenu} submenu={item.submenu} />
                <span className="se-ctx-label">{itemLabel(item.submenu, item.submenu, layout, bots, t)}</span>
                <ChevronRight size={13} strokeWidth={2} className="se-ctx-chev" aria-hidden="true" />
              </button>
              {open && (
                <SubmenuPopover
                  anchorEl={subAnchor}
                  items={item.children}
                  layout={layout}
                  bots={bots}
                  t={t}
                  labelledBy={labelledBy}
                  onAction={onAction}
                />
              )}
            </div>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className={`se-ctx-item${item.id === "remove" || item.id === "close" ? " is-danger" : ""}`}
            onMouseEnter={() => setOpenSub(null)}
            onClick={() => onAction(item.id)}
          >
            <ItemIcon id={item.id} />
            <span className="se-ctx-label">{itemLabel(item.id, undefined, layout, bots, t)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function SessionContextMenu({ menu, layout, bots, browserOpen, t, onClose, onAction }: Props) {
  const labelId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    if (!menu) return;
    const node = box.current;
    const width = node?.offsetWidth || 236;
    const height = node?.offsetHeight || 360;
    setPos(clamp(menu.x, menu.y, width, height));
    if (!menu.fromKeyboard) node?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        menu.restore?.focus();
      }
    };
    const onPointer = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const items = organizeForDisplay(contextMenuItems(menu.target, layout, bots, browserOpen));

  return createPortal(
    <div
      ref={box}
      className="se-ctx-layer"
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        box.current?.querySelector<HTMLButtonElement>(".se-ctx-item")?.focus();
      }}
    >
      <span id={labelId} className="sr-only">{t("ctx.menu")}</span>
      <MenuList
        items={items}
        layout={layout}
        bots={bots}
        t={t}
        labelledBy={labelId}
        autoFocus={menu.fromKeyboard}
        header={{ name: menu.target.name, meta: menu.target.branch ?? null }}
        onAction={(id) => onAction(id, menu.target)}
      />
    </div>,
    document.body,
  );
}

export function SessionContextDialogs({
  kind,
  target,
  layout,
  project,
  t,
  onCancel,
  onSaveEdit,
  onSaveGroup,
}: {
  kind: "edit" | "group" | null;
  target: ContextTarget | null;
  layout: Pick<Layout, "colors" | "projectColors" | "projectIcons">;
  /** The project of `target`: its own name gives the automatic color. */
  project?: { path: string; name: string; talks: boolean };
  t: TFn;
  onCancel: () => void;
  /** `color`: a place on the list, "#RRGGBB", "" to give up the own one, or null when none was picked. `icon` null: the usual one. */
  onSaveEdit: (name: string, color: number | string | null, icon: string | null) => void;
  onSaveGroup: (name: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(target?.name ?? "");
  const savedColor = (target && (hexColor(layout.projectColors?.[target.id] ?? "") ?? layout.colors[target.id])) ?? null;
  const [color, setColor] = useState<number | string | null>(savedColor);
  /** The field for a color of one's own: also text that is not a color yet. */
  const [hex, setHex] = useState(typeof savedColor === "string" ? savedColor : "");
  const usual = usualIcon(project?.talks);
  const savedIcon = (target && layout.projectIcons?.[target.id]) || usual;
  const [icon, setIcon] = useState(savedIcon);
  const [group, setGroup] = useState("");

  useEffect(() => {
    setName(target?.name ?? "");
    setColor(savedColor);
    setHex(typeof savedColor === "string" ? savedColor : "");
    setIcon(savedIcon);
    setGroup(target?.name ?? "");
  }, [target, kind, savedColor, savedIcon]);

  useEffect(() => {
    const node = dialogRef.current;
    if (!node) return;
    if (kind && target) {
      if (!node.open) node.showModal();
    } else if (node.open) {
      node.close();
    }
  }, [kind, target]);

  if (!kind || !target) return null;

  const ofProject = target.kind === "project";
  const noColor = !!hex.trim() && !hexColor(hex);
  const usualColor = projectColor(project ?? { path: target.id, name: target.name }, layout.colors);
  const shown = typeof color === "number" ? PROJECT_COLORS[color % PROJECT_COLORS.length] : color || usualColor;
  const writeHex = (text: string) => {
    setHex(text);
    const own = hexColor(text);
    if (own) setColor(own);
    // An emptied field takes back only a color that came from it.
    else if (!text.trim() && typeof color === "string") setColor(typeof savedColor === "string" ? "" : savedColor);
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      className="dialog se-ctx-dialog"
      aria-labelledby="se-ctx-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="subheading" id="se-ctx-dialog-title">
        {kind === "edit" ? t("ctx.edit") : t("ctx.groupNew")}
      </div>
      {kind === "edit" && (
        <>
          <label className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.editName")}</span>
            <input className="field" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          </label>
          <div className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.editColor")}</span>
            <div className="se-ctx-swatches" role="group" aria-label={t("ctx.editColor")}>
              {PROJECT_COLOR_ORDER.map((index, place) => (
                <button
                  key={index}
                  type="button"
                  className="se-ctx-swatch"
                  aria-pressed={color === index}
                  aria-label={`${t("ctx.editColor")} ${place + 1}`}
                  style={{ background: PROJECT_COLORS[index] }}
                  onClick={() => { setColor(index); setHex(""); }}
                />
              ))}
            </div>
            {ofProject && (
              <div className="se-ctx-own">
                <input
                  type="color"
                  className="se-ctx-picker"
                  aria-label={t("ctx.editOwnPick")}
                  title={t("ctx.editOwnPick")}
                  data-on={typeof color === "string" && color !== ""}
                  value={shown.toLowerCase()}
                  onChange={(event) => writeHex(hexColor(event.target.value) ?? "")}
                />
                <label className="row" style={{ gap: 8 }}>
                  <span className="lbl">{t("ctx.editOwnColor")}</span>
                  <input
                    className="field mono se-ctx-hex"
                    value={hex}
                    placeholder="#RRGGBB"
                    maxLength={9}
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={noColor}
                    aria-describedby={noColor ? "se-ctx-hex-error" : undefined}
                    onChange={(event) => writeHex(event.target.value)}
                  />
                </label>
              </div>
            )}
            {ofProject && noColor && <div id="se-ctx-hex-error" className="t-rose" role="alert">{t("ctx.editOwnWrong")}</div>}
          </div>
          {ofProject && (
            <div className="stack" style={{ gap: 6 }}>
              <span className="lbl">{t("ctx.editIcon")}</span>
              <div className="se-ctx-icons" role="group" aria-label={t("ctx.editIcon")} style={{ color: shown }}>
                {PROJECT_ICONS.map(({ id, path }) => (
                  <button
                    key={id}
                    type="button"
                    className="se-ctx-icon"
                    aria-pressed={icon === id}
                    aria-label={t(`ctx.icon.${id}`)}
                    title={t(`ctx.icon.${id}`)}
                    onClick={() => setIcon(id)}
                  >
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="dlg-foot">
            <button type="button" className="btn-quiet" onClick={onCancel}>{t("common.cancel")}</button>
            <button type="button" className="btn-primary" disabled={ofProject && noColor} onClick={() => onSaveEdit(name.trim() || target.name, color, icon === usual ? null : icon)}>{t("ctx.editSave")}</button>
          </div>
        </>
      )}
      {kind === "group" && (
        <>
          <label className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.groupName")}</span>
            <input className="field" value={group} onChange={(event) => setGroup(event.target.value)} autoFocus />
          </label>
          <div className="dlg-foot">
            <button type="button" className="btn-quiet" onClick={onCancel}>{t("common.cancel")}</button>
            <button type="button" className="btn-primary" onClick={() => onSaveGroup(group)}>{t("ctx.groupCreate")}</button>
          </div>
        </>
      )}
    </dialog>,
    document.body,
  );
}
