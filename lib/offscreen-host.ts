export interface OffscreenDeps {
  hasDocument(): Promise<boolean>;
  createDocument(): Promise<void>;
  closeDocument(): Promise<void>;
  /** Sends a message to the offscreen document. Rejects when there is no receiver. */
  send<T>(message: unknown): Promise<T | undefined>;
}

/**
 * Owns the offscreen document: creates it on demand and closes it when the document says it is idle.
 * A close never overlaps a request. Requests wait for a running close, then create a fresh document.
 */
export class OffscreenHost {
  private busy = 0;
  private creating: Promise<void> | null = null;
  private closing: Promise<void> | null = null;

  constructor(private readonly deps: OffscreenDeps) {}

  async score(texts: string[]): Promise<number[]> {
    this.busy++;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await this.closing;
          await this.ensure();
          const response = await this.deps.send<{ scores: number[] }>({ target: 'offscreen', type: 'score', texts });
          if (!response) throw new Error('no response from offscreen document');
          return response.scores;
        } catch (error) {
          if (attempt >= 1) throw error;
        }
      }
    } finally {
      this.busy--;
    }
  }

  /** Called when the offscreen document reports idle. Closes it only if nothing is running on either side. */
  closeIfIdle(): Promise<void> {
    if (this.busy > 0 || this.closing) return this.closing ?? Promise.resolve();
    const run = (async () => {
      try {
        if (!(await this.deps.hasDocument())) return;
        const reply = await this.deps.send<{ idle: boolean }>({ target: 'offscreen', type: 'close-if-idle' });
        if (reply?.idle && this.busy === 0) await this.deps.closeDocument();
      } catch {
        // Document is already gone or unreachable. Nothing to close.
      } finally {
        this.closing = null;
      }
    })();
    this.closing = run;
    return run;
  }

  private async ensure(): Promise<void> {
    if (await this.deps.hasDocument()) return;
    this.creating ??= this.deps.createDocument().finally(() => {
      this.creating = null;
    });
    await this.creating;
  }
}
