/**
 * The one dice roller. Seeded, so the same seed and the same choices always give the same
 * fight. Every draw is counted, which is how the engine knows a step can be undone
 * (nothing random has happened since) and how tests prove a replay is exact.
 */
export class Rng {
  private state: number;
  draws = 0;
  /** Tests can queue exact die results; they are used before the generator is. */
  private forced: number[] = [];

  constructor(readonly seed: number) {
    this.state = seed >>> 0;
  }

  force(...results: number[]): void {
    this.forced.push(...results);
  }

  private next(): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** One die with the given number of sides, 1..sides. */
  die(sides: number): number {
    this.draws++;
    const f = this.forced.shift();
    if (f !== undefined) return f;
    return 1 + Math.floor(this.next() * sides);
  }

  dice(count: number, sides: number): number[] {
    return Array.from({ length: count }, () => this.die(sides));
  }
}
