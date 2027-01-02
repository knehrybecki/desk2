import type { PickedAttachment } from "./chatStore";

/** Claude refuses an image above 5 MB of base64, which is a third larger than the file. */
const IMAGE_BYTES = 3.75 * 1024 * 1024;
/** One larger image makes Claude refuse every later message of a conversation with many images. */
const IMAGE_EDGE = 2000;
const PREVIEW_EDGE = 480;

type ImageExt = "png" | "jpg" | "webp" | "gif";

/** Small pictures of attached images by attachment path, for the composer and the sent message. They live as long as the window. */
const previews = new Map<string, string>();
export const previewOf = (path: string): string | undefined => previews.get(path);
export const rememberPreview = (path: string, dataUrl: string) => { if (path && dataUrl) previews.set(path, dataUrl); };

/** The same picture under another path: on the computer that it was sent to. */
export const samePreview = (from: string, to: string) => { const shown = previews.get(from); if (shown) previews.set(to, shown); };

export const isImage = (a: PickedAttachment) => a.image !== null;

/** The format by content: a downloaded "photo.png" is often a JPEG. */
export function imageExt(head: Uint8Array): ImageExt | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}

/**
 * Files of a paste; empty when the text is what was meant. Office adds a picture of the copied cells to their text,
 * a browser adds the address to a copied image, a file manager the names of the files.
 */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData"> | null | undefined): File[] {
  const files = Array.from(data?.files ?? []);
  if (!data || !files.length) return [];
  const text = data.getData("text/plain").trim();
  return !text || /^(https?|data|blob|file):\S+$/.test(text) || files.some((f) => text.includes(f.name)) ? files : [];
}

function draw(image: ImageBitmap, edge: number, background?: string): HTMLCanvasElement {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext("2d")!;
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** The browser recognizes the common formats by content; an iPhone photo needs its type. */
const TYPES: Record<string, string> = { heic: "image/heic", heif: "image/heif", avif: "image/avif", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp" };
const fromBase64 = (data: string, path: string) =>
  new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: TYPES[path.split(".").pop()!.toLowerCase()] ?? "" });

/** The image within the limits of the agents (a large screenshot gets smaller) and its small picture; null when it cannot be read. */
export async function prepareImage(file: Blob): Promise<{ data: string; ext: ImageExt; preview: string } | null> {
  const ext = imageExt(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  try {
    const preview = draw(bitmap, PREVIEW_EDGE, "#fff").toDataURL("image/jpeg", 0.82);
    if (ext && file.size <= IMAGE_BYTES && Math.max(bitmap.width, bitmap.height) <= IMAGE_EDGE) return { data: await base64(file), ext, preview };
    for (const quality of ext === "jpg" ? [0.9, 0.75, 0.5] : [null, 0.9, 0.75, 0.5]) {
      const canvas = draw(bitmap, IMAGE_EDGE, quality === null ? undefined : "#fff");
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, quality === null ? "image/png" : "image/jpeg", quality ?? undefined));
      if (blob && blob.size <= IMAGE_BYTES) return { data: await base64(blob), ext: quality === null ? "png" : "jpg", preview };
    }
    return null;
  } finally {
    bitmap.close();
  }
}

export interface AttachContext {
  cwd: string;
  /** Saves image bytes that have no file and returns the path. */
  keep: (data: string) => Promise<string>;
  /** A terminal chat can only type a path, never send bytes. */
  terminal: boolean;
}

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const inside = (path: string, dir: string) => !!dir && (path.startsWith(dir.replace(/[\\/]+$/, "") + "/") || path.startsWith(dir.replace(/[\\/]+$/, "") + "\\"));

let unsaved = 0;

/** Attachments for pasted or dropped files. `paths` come from the system: a web page never learns where a file lives. */
export async function attachFiles(files: File[], paths: string[], ctx: AttachContext): Promise<{ attachments: PickedAttachment[]; refused: string[] }> {
  const attachments: PickedAttachment[] = [];
  const refused: string[] = [];
  const left = [...paths];
  const take = (file: File) => {
    const i = files.length === paths.length ? 0 : left.findIndex((p) => baseName(p).normalize() === file.name.normalize());
    return i < 0 ? null : left.splice(i, 1)[0];
  };
  for (const file of files) {
    let path = take(file);
    const image = file.type === "image/svg+xml" ? null : await prepareImage(file).catch(() => null);
    if (image && !path) path = await ctx.keep(image.data).catch(() => ctx.terminal ? null : `obraz-${Date.now()}-${++unsaved}.${image.ext}`);
    if (!path) {
      refused.push(file.name);
      continue;
    }
    if (image) previews.set(path, image.preview);
    attachments.push({ path, external: !inside(path, ctx.cwd), image: image?.data ?? null });
  }
  // Folders, which the page may not get at all.
  for (const path of left) attachments.push({ path, external: !inside(path, ctx.cwd), image: null });
  return { attachments, refused };
}

/** The same limits and small pictures for images chosen in the file dialog; one that cannot be read goes by path. */
export const preparePicked = (picked: PickedAttachment[]): Promise<PickedAttachment[]> =>
  Promise.all(picked.map(async (a) => {
    const image = a.image === null ? null : await prepareImage(fromBase64(a.image, a.path)).catch(() => null);
    if (image) previews.set(a.path, image.preview);
    return { ...a, image: image?.data ?? null };
  }));

/** Puts the mark of an image at the cursor, as a word of its own. */
export function insertMark(text: string, from: number, to: number, mark: string): { text: string; caret: number } {
  const before = text.slice(0, from);
  const after = text.slice(to);
  const head = before + (!before || /\s$/.test(before) ? "" : " ") + mark + (/^\s/.test(after) ? "" : " ");
  return { text: head + after, caret: head.length };
}

/** New numbers for the image marks in a text; null removes the mark. */
export const renumberMarks = (text: string, to: (n: number) => number | null): string =>
  text.replace(/\[(Obraz|Image) #(\d+)\]( ?)/g, (_, word: string, n: string, gap: string) => {
    const next = to(Number(n));
    return next === null ? "" : `[${word} #${next}]${gap}`;
  });
