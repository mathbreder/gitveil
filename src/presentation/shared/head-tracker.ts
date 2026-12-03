export class HeadTracker {
  private current: string | undefined;
  private baseline: string | undefined;

  constructor(initial: string | undefined) {
    this.current = initial;
    this.baseline = initial;
  }

  public recordHead(head: string | undefined): void {
    if (head !== this.current) {
      this.baseline = this.current;
      this.current = head;
    }
  }

  public finishCheckout(head: string | undefined): boolean {
    this.recordHead(head);
    const moved = this.current !== this.baseline;
    this.baseline = this.current;

    return moved;
  }
}
