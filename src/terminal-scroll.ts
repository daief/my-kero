export class TerminalScroll {
  private y = 0;
  private time = 0;
  private velocity = 0;
  private pending = 0;
  private released = false;

  start(y: number, time: number) {
    this.y = y;
    this.time = time;
    this.velocity = this.pending = 0;
    this.released = false;
  }

  move(y: number, time: number) {
    const distance = y - this.y;
    const elapsed = Math.max(8, time - this.time);
    this.velocity = Math.max(-3, Math.min(3, distance / elapsed));
    this.pending += distance;
    this.y = y;
    this.time = time;
  }

  release(time: number) {
    if (time - this.time > 80) this.velocity = 0;
    this.time = time;
    this.released = true;
  }

  tick(time: number, step: number) {
    if (this.released) {
      const elapsed = Math.min(32, Math.max(0, time - this.time));
      this.pending += this.velocity * 180 * (1 - Math.exp(-elapsed / 180));
      this.velocity *= Math.exp(-elapsed / 180);
      this.time = time;
    }
    const count = Math.max(-4, Math.min(4, Math.trunc(this.pending / step)));
    this.pending -= count * step;
    return { count, active: Math.abs(this.pending) >= step || (this.released && Math.abs(this.velocity) > .02) };
  }
}
