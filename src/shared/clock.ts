// "Time can be told": business code asks a Clock for the time instead of calling Date.now(),
// so tests and the scenario runner can jump to any moment (deadlines, publication minute).
export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  private offsetMs = 0;

  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  /** Test control: from now on, "now" is `at` (and keeps ticking from there). */
  setNow(at: Date): void {
    this.offsetMs = at.getTime() - Date.now();
  }

  reset(): void {
    this.offsetMs = 0;
  }
}
