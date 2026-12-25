/** What `update://progress` (update.rs) says while a new version of Desk is downloaded. */
export interface UpdateProgress {
  downloaded: number;
  /** Null when the server does not give the size. */
  total: number | null;
  /** The whole package is here; Desk installs it now. */
  finished: boolean;
}

const mb = (bytes: number) => (bytes / 1e6).toFixed(1);

/** The width of the bar, the percentage (undefined while the size is unknown) and the size as text. */
export function updateProgressView(p: UpdateProgress | null): { finished: boolean; percent?: number; width: string; size: string } {
  if (!p) return { finished: false, percent: 0, width: "0%", size: "" };
  if (p.finished) return { finished: true, percent: 100, width: "100%", size: `${mb(p.downloaded)} MB` };
  if (!p.total) return { finished: false, percent: undefined, width: "100%", size: `${mb(p.downloaded)} MB` };
  const percent = Math.min(100, Math.floor((p.downloaded / p.total) * 100));
  return { finished: false, percent, width: `${percent}%`, size: `${mb(p.downloaded)} / ${mb(p.total)} MB` };
}
