import type { ChatStore, Thread } from "./chatStore";
import type { MessageQueue } from "./messageQueue";
import { isUnder, type DiskView, type KnownDisk } from "./worktreeDisk";

/** Written by Desk (`guard.rs` and below) about the disk of the worktrees, not by the owner. */
const HEADERS = ["[Desk: automatyczna wiadomość o dysku, nie od właściciela]", "[Desk: an automatic message about the disk, not from the owner]"];
export const isDiskNote = (text: string) => HEADERS.some((h) => text.startsWith(h));

const goOn = (disk: string, path: string) =>
  `${HEADERS[0]}\nDysk „${disk}” był odłączony i ta rozmowa stała. Jest znów podłączony, a Twój folder to ${path}. Najpierw sprawdź stan plików (git status, git diff) i to, czy ostatnia zmiana zapisała się w całości. Potem dokończ to, nad czym pracujesz.`;

/** The disk a chat waits for: its tile is paused, or its folder is away. */
export function pausedBy(view: DiskView, { tile, cwd }: { tile?: Thread["meta"]["tile"]; cwd: string }): KnownDisk | undefined {
  const paused = tile ? view.paused.find((p) => p.slug === tile) : undefined;
  return view.disks.find((d) => (paused ? d.id === paused.disk : !d.present && isUnder(cwd, d.mount)));
}

/**
 * Lets the chats go when the disk with their folder goes away, before they run into errors, and goes on with the
 * same conversations when it is back, maybe under another path. The core does the same with the terminals, and
 * tells the tiles that worked to go on.
 */
export class DiskPauses {
  private view: DiskView | null = null;
  /** By chat: the disk it waits for, and whether it worked. */
  private stopped = new Map<string, { disk: string; busy: boolean }>();

  constructor(private store: ChatStore, private queue: MessageQueue) {}

  /** It worked when its disk went away, and goes on when the disk is back. */
  worked = (id: string): boolean => !!this.stopped.get(id)?.busy;

  connect = () => this.store.subscribe(this.look);

  show(view: DiskView) {
    this.view = view;
    this.look();
  }

  private look = () => {
    const { view } = this;
    if (!view?.disks.length) return;
    for (const { meta, chat } of this.store.getSnapshot()) {
      const disk = pausedBy(view, meta);
      const was = this.stopped.get(meta.id);
      if (disk) {
        if (was) continue;
        this.stopped.set(meta.id, { disk: disk.id, busy: chat.busy });
        void this.store.suspend(meta.id);
        continue;
      }
      if (was && view.locked) continue;
      const path = moved(view, meta.cwd, was?.disk);
      if (!was) {
        if (path && !chat.busy) this.store.moveFolder(meta.id, path);
        continue;
      }
      this.stopped.delete(meta.id);
      if (path) this.store.moveFolder(meta.id, path);
      this.store.resume(meta.id);
      const back = view.disks.find((d) => d.id === was.disk);
      // A tile hears it from the core, once for its terminal and its chat.
      if (was.busy && !meta.tile && back) this.queue.add(meta.id, goOn(back.name, path ?? meta.cwd), [], "after");
    }
    for (const id of this.stopped.keys()) if (!this.store.get(id)) this.stopped.delete(id);
  };
}

/** The new path of a folder on a disk that is mounted elsewhere now. `waited`: the chat is known to be of this disk. */
function moved(view: DiskView, cwd: string, waited?: string): string | null {
  for (const d of view.disks) {
    if (!d.present || isUnder(cwd, d.mount)) continue;
    const old = d.was.find((w) => isUnder(cwd, w));
    if (!old) continue;
    const path = d.mount + cwd.slice(old.length);
    // Another disk may have the old path now: only what Desk itself made there is known to be of this one.
    if (d.id === waited || Object.values(d.folders).some((f) => isUnder(path, f))) return path;
  }
  return null;
}
