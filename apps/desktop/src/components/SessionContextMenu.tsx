import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Bot, Layout } from "@desk2/protocol";
import { PROJECT_COLORS } from "@/lib/projectView";
import {
  CONTEXT_STATUSES,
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
  sleep: "ctx.sleep",
  wake: "ctx.wake",
  unread: "ctx.unread",
  read: "ctx.read",
  mute: "ctx.mute",
  unmute: "ctx.unmute",
  remove: "ctx.remove",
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
  t: TFn;
  onClose: () => void;
  onAction: (id: string, target: ContextTarget) => void;
}

function itemLabel(id: string, submenu: string | undefined, layout: Layout, bots: Bot[], t: TFn): string {
  if (submenu && SUBMENU_KEYS[submenu]) return t(SUBMENU_KEYS[submenu]);
  if (STATUS_KEYS[id]) return t(STATUS_KEYS[id]);
  if (ACTION_KEYS[id]) return t(ACTION_KEYS[id]);
  return layout.projectGroups?.find((group) => group.id === id)?.name
    ?? bots.find((bot) => bot.id === id)?.name
    ?? id;
}

function clamp(x: number, y: number, width: number, height: number): { left: number; top: number } {
  const pad = 8;
  return {
    left: Math.max(pad, Math.min(x, window.innerWidth - width - pad)),
    top: Math.max(pad, Math.min(y, window.innerHeight - height - pad)),
  };
}

function MenuList({
  items,
  layout,
  bots,
  t,
  labelledBy,
  onAction,
  autoFocus,
}: {
  items: ContextMenuItem[];
  layout: Layout;
  bots: Bot[];
  t: TFn;
  labelledBy: string;
  onAction: (id: string) => void;
  autoFocus: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);

  const buttons = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? [])];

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
      className="menu se-ctx-menu"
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
            queueMicrotask(() => {
              ref.current?.querySelector<HTMLButtonElement>(`[data-submenu="${submenu}"]`)
                ?.parentElement?.querySelector<HTMLButtonElement>(".menu button")
                ?.focus();
            });
          }
        } else if (event.key === "ArrowLeft" && openSub) {
          event.preventDefault();
          event.stopPropagation();
          const trigger = ref.current?.querySelector<HTMLButtonElement>(`[data-submenu="${openSub}"]`);
          setOpenSub(null);
          trigger?.focus();
        } else if (event.key === "Escape" && openSub) {
          event.preventDefault();
          event.stopPropagation();
          const trigger = ref.current?.querySelector<HTMLButtonElement>(`[data-submenu="${openSub}"]`);
          setOpenSub(null);
          trigger?.focus();
        }
      }}
    >
      {items.map((item, index) => {
        if (item.kind === "separator") return <div key={`sep-${index}`} className="sep" role="separator" />;
        if (item.kind === "submenu") {
          const open = openSub === item.submenu;
          return (
            <div key={item.submenu} className="se-ctx-sub">
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={open}
                data-submenu={item.submenu}
                onMouseEnter={() => setOpenSub(item.submenu)}
                onClick={() => setOpenSub(item.submenu)}
              >
                <span>{itemLabel(item.submenu, item.submenu, layout, bots, t)}</span>
                <span aria-hidden="true">›</span>
              </button>
              {open && (
                <MenuList
                  items={item.children}
                  layout={layout}
                  bots={bots}
                  t={t}
                  labelledBy={labelledBy}
                  onAction={onAction}
                  autoFocus={false}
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
            className={item.id === "remove" ? "danger" : undefined}
            onMouseEnter={() => setOpenSub(null)}
            onClick={() => onAction(item.id)}
          >
            {itemLabel(item.id, undefined, layout, bots, t)}
          </button>
        );
      })}
    </div>
  );
}

export function SessionContextMenu({ menu, layout, bots, t, onClose, onAction }: Props) {
  const labelId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useEffect(() => {
    if (!menu) return;
    const node = box.current;
    const width = node?.offsetWidth ?? 240;
    const height = node?.offsetHeight ?? 320;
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
  const items = contextMenuItems(menu.target, layout, bots);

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
        box.current?.querySelector<HTMLButtonElement>(".menu button")?.focus();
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
        onAction={(id) => onAction(id, menu.target)}
      />
    </div>,
    document.body,
  );
}

export function SessionContextDialogs({
  kind,
  target,
  t,
  onCancel,
  onConfirmRemove,
  onSaveEdit,
  onSaveGroup,
}: {
  kind: "remove" | "edit" | "group" | null;
  target: ContextTarget | null;
  t: TFn;
  onCancel: () => void;
  onConfirmRemove: () => void;
  onSaveEdit: (name: string, color: number) => void;
  onSaveGroup: (name: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(target?.name ?? "");
  const [color, setColor] = useState(0);
  const [group, setGroup] = useState("");

  useEffect(() => {
    setName(target?.name ?? "");
    setColor(0);
    setGroup(target?.name ?? "");
  }, [target, kind]);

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
        {kind === "remove" ? t("ctx.removeAsk", { name: target.name }) : kind === "edit" ? t("ctx.edit") : t("ctx.groupNew")}
      </div>
      {kind === "remove" && (
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn-ghost" onClick={onCancel}>{t("common.cancel")}</button>
          <button type="button" className="btn-primary" onClick={onConfirmRemove}>{t("ctx.removeConfirm")}</button>
        </div>
      )}
      {kind === "edit" && (
        <>
          <label className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.editName")}</span>
            <input className="field" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          </label>
          <div className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.editColor")}</span>
            <div className="row" style={{ gap: 8 }}>
              {PROJECT_COLORS.map((value, index) => (
                <button
                  key={value}
                  type="button"
                  className="se-ctx-swatch"
                  aria-pressed={color === index}
                  aria-label={`${t("ctx.editColor")} ${index + 1}`}
                  style={{ background: value }}
                  onClick={() => setColor(index)}
                />
              ))}
            </div>
          </div>
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn-ghost" onClick={onCancel}>{t("common.cancel")}</button>
            <button type="button" className="btn-primary" onClick={() => onSaveEdit(name.trim() || target.name, color)}>{t("ctx.editSave")}</button>
          </div>
        </>
      )}
      {kind === "group" && (
        <>
          <label className="stack" style={{ gap: 6 }}>
            <span className="lbl">{t("ctx.groupName")}</span>
            <input className="field" value={group} onChange={(event) => setGroup(event.target.value)} autoFocus />
          </label>
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="btn-ghost" onClick={onCancel}>{t("common.cancel")}</button>
            <button type="button" className="btn-primary" onClick={() => onSaveGroup(group)}>{t("ctx.groupCreate")}</button>
          </div>
        </>
      )}
    </dialog>,
    document.body,
  );
}
