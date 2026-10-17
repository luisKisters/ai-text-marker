/**
 * Fires `onIdle` once nothing has run for `ms`. The timer only runs while no work is active,
 * so a long job can never be cut off, and `isIdle()` lets the owner re-check before closing.
 */
export class IdleGate {
  private active = 0;
  private lastEnd: number;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ms: number,
    private readonly onIdle: () => void,
    private readonly now: () => number = Date.now,
  ) {
    this.lastEnd = now();
  }

  begin(): void {
    this.active++;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  end(): void {
    this.active = Math.max(0, this.active - 1);
    this.lastEnd = this.now();
    if (this.active === 0) this.arm();
  }

  arm(): void {
    clearTimeout(this.timer);
    if (this.active > 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.isIdle()) this.onIdle();
    }, this.ms);
  }

  isIdle(): boolean {
    return this.active === 0 && this.now() - this.lastEnd >= this.ms - 50;
  }
}
