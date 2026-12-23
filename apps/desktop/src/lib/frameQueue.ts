/** Work in one frame before the rest waits for the next one, so a grid of many terminals does not freeze the window. */
const FRAME_BUDGET_MS = 8;

/** Runs jobs over several frames, at least one a frame. */
export class FrameQueue {
  private jobs: { key: string; run: () => void }[] = [];
  private scheduled = false;

  constructor(
    private readonly nextFrame: (run: () => void) => void = (run) => void requestAnimationFrame(run),
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The first job of a burst runs at once, so switching to a single terminal waits for nothing. */
  add(key: string, run: () => void): void {
    if (this.scheduled) {
      this.jobs.push({ key, run });
      return;
    }
    this.schedule();
    run();
  }

  /** Jobs of this key go before the others. */
  hurry(key: string): void {
    this.jobs = [...this.jobs.filter((j) => j.key === key), ...this.jobs.filter((j) => j.key !== key)];
  }

  drop(key: string): void {
    this.jobs = this.jobs.filter((j) => j.key !== key);
  }

  private schedule(): void {
    this.scheduled = true;
    this.nextFrame(() => this.frame());
  }

  private frame(): void {
    this.scheduled = false;
    if (this.jobs.length === 0) return;
    this.schedule();
    const start = this.now();
    do this.jobs.shift()!.run();
    while (this.jobs.length > 0 && this.now() - start < FRAME_BUDGET_MS);
  }
}
