import type { Artifact } from "@desk2/protocol";

export interface Size {
  width: number;
  height: number;
}
/** How the owner looks at a page: fitted to the width or in its own size, as on a computer or on a phone. */
export interface Look {
  zoom: "fit" | "full";
  phone: boolean;
}
/** What a page says about itself (page.rs); null: it says nothing. */
export type Told = Size | null;

const COMPUTER: Size = { width: 1600, height: 1000 };
const PHONE: Size = { width: 390, height: 844 };
const WIDEST = 4000;
/** The scrollbar of Desk (desk-proto.css). */
const BAR = 10;

/** A document and a picture fit any width by themselves; a page made for a screen gets that screen. */
const reflows = ({ kind, format }: Pick<Artifact, "kind" | "format">) => format !== "html" || kind === "document";
/** Text has no size of its own: nothing to choose. */
export const hasSizes = (a: Pick<Artifact, "format">) => a.format !== "markdown";
export const hasPhone = (a: Pick<Artifact, "kind" | "format">) => !reflows(a);

/** The screen a page is laid out on; null: the room there is. */
export function screenOf(artifact: Pick<Artifact, "kind" | "format">, look: Look): Size | null {
  if (hasPhone(artifact)) return look.phone ? PHONE : COMPUTER;
  return hasSizes(artifact) && look.zoom === "full" ? COMPUTER : null;
}

/** The size from the message of a page. Any page can send anything, so only two sane numbers count. */
export function toldSize(data: unknown): Size | null {
  const size = (data as { deskArtifact?: unknown } | null)?.deskArtifact;
  if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0)) return null;
  return { width: Math.min(size[0], WIDEST), height: size[1] };
}

/**
 * The size of the frame and how much it is scaled down. The page never learns how narrow the room is, so it keeps the
 * layout of its screen. A page as high as the screen is an app window and stays one; a longer one takes the whole
 * height of the room and scrolls inside. `told` is undefined until the page is loaded.
 */
export function frameOf(room: Size, screen: Size, zoom: Look["zoom"], told: Told | undefined): Size & { scale: number } {
  const width = screen === COMPUTER && told ? Math.max(screen.width, told.width) : screen.width;
  const long = told === null || (!!told && told.height > screen.height + 1);
  const fit = (across: number) => (zoom === "fit" && across > 0 ? Math.min(1, across / width) : 1);
  const scale = fit(room.width);
  if (!long) return { width, height: screen.height, scale: screen.height * scale > room.height ? fit(room.width - BAR) : scale };
  const high = room.height - (width * scale > room.width + 1 ? BAR : 0);
  return { width, height: Math.max(1, Math.round(high / scale)), scale };
}
