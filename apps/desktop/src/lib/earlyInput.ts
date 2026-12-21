/** Keeps what is typed while a terminal is still attaching to its session, and replays it once the pty exists. */
export class EarlyInput {
  private held = "";
  private attached = false;

  constructor(
    private readonly send: (data: string) => void,
    private readonly limit = 64 * 1024,
  ) {}

  write(data: string): void {
    if (this.attached) {
      this.send(data);
      return;
    }
    this.held = (this.held + data).slice(-this.limit);
  }

  ready(): void {
    if (this.attached) return;
    this.attached = true;
    const data = this.held;
    this.held = "";
    if (data) this.send(data);
  }

  discard(): void {
    this.held = "";
  }
}
