export class RefreshCoordinator {
  private activePromise: Promise<void> | undefined;
  private resolveCurrentRun: (() => void) | undefined;
  private trailingQueued = false;
  private trailingPromise: Promise<void> | undefined;
  private resolveTrailing: (() => void) | undefined;
  private disposed = false;

  constructor(
    private readonly task: () => Promise<void>,
    private readonly onError?: (error: unknown) => void,
  ) {}

  public request(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    if (this.activePromise === undefined) {
      return this.startLoop();
    }
    this.trailingQueued = true;
    if (this.trailingPromise === undefined) {
      this.trailingPromise = new Promise<void>((resolve) => {
        this.resolveTrailing = resolve;
      });
    }

    return this.trailingPromise;
  }

  public schedule(): void {
    void this.request();
  }

  public async waitForIdle(): Promise<void> {
    while (this.activePromise !== undefined || this.trailingPromise !== undefined) {
      const active = this.activePromise;
      if (active !== undefined) {
        await active;
      }
      const trailing = this.trailingPromise;
      if (trailing !== undefined) {
        await trailing;
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.trailingQueued = false;
    const finishCurrent = this.resolveCurrentRun;
    this.resolveCurrentRun = undefined;
    finishCurrent?.();
    const finishTrailing = this.resolveTrailing;
    this.resolveTrailing = undefined;
    this.trailingPromise = undefined;
    finishTrailing?.();
  }

  private startLoop(): Promise<void> {
    const initialRun = new Promise<void>((resolve) => {
      this.resolveCurrentRun = resolve;
    });
    this.activePromise = this.executeLoop();

    return initialRun;
  }

  private async runOnce(): Promise<void> {
    const finishRun = this.takeCurrentRunResolver();
    try {
      await this.task();
    } catch (error) {
      this.onError?.(error);
    } finally {
      finishRun?.();
    }
  }

  private async executeLoop(): Promise<void> {
    try {
      while (!this.disposed) {
        await this.runOnce();
        if (!this.trailingQueued || this.disposed) {
          break;
        }
        this.promoteTrailingToCurrent();
      }
    } finally {
      this.activePromise = undefined;
      this.resolveCurrentRun?.();
      this.resolveCurrentRun = undefined;
      if (!this.trailingQueued || this.disposed) {
        this.resolveTrailing?.();
        this.resolveTrailing = undefined;
        this.trailingPromise = undefined;
      }
    }
  }

  private takeCurrentRunResolver(): (() => void) | undefined {
    const resolve = this.resolveCurrentRun;
    this.resolveCurrentRun = undefined;

    return resolve;
  }

  private promoteTrailingToCurrent(): void {
    this.trailingQueued = false;
    this.resolveCurrentRun = this.resolveTrailing;
    this.trailingPromise = undefined;
    this.resolveTrailing = undefined;
  }
}
