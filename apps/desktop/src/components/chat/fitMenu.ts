/** Distance that a menu keeps from the edges of its conversation. */
const EDGE = 8;

/** Free height over an element, up to the top of the conversation: a tile cuts off what does not fit. */
export function roomOver(el: Element | null | undefined): number {
  const pane = el?.closest(".chat-appearance");
  return pane ? Math.max(140, el!.getBoundingClientRect().top - pane.getBoundingClientRect().top - 18) : 480;
}

/** How far to move a menu sideways so that all of it is in the conversation. The left edge wins when it is too wide. */
export function shiftInto(left: number, width: number, pane: { left: number; right: number }): number {
  const over = Math.min(0, pane.right - EDGE - (left + width));
  return Math.max(over, pane.left + EDGE - left);
}

/** Keeps the open menu of the message field inside its conversation: never taller, wider or further to the side. */
export function fitMenu(field: Element | null | undefined): void {
  const menu = field?.closest(".composer-wrap")?.querySelector<HTMLElement>("[data-popup] > :is(.menu, .cx-ctx)");
  const holder = menu?.parentElement;
  const pane = menu?.closest(".chat-appearance")?.getBoundingClientRect();
  if (!menu || !holder || !pane) return;
  const set = (name: string, px: number) => menu.style.setProperty(name, `${Math.round(px)}px`);
  set("--menu-room", roomOver(holder));
  set("--menu-width", pane.width - 2 * EDGE);
  // `offsetLeft` and `offsetWidth` know nothing of the move itself or of the opening animation.
  set("--menu-shift", shiftInto(holder.getBoundingClientRect().left + menu.offsetLeft, menu.offsetWidth, pane));
}
