/** The battle grid: terrain, distance, line of effect, cover, areas and movement search. No rules mode code here. */

export interface Pt {
  x: number;
  y: number;
}

/**
 * floor      open ground
 * wall       blocks movement and line of effect
 * low        a solid object about half a person tall (crate, tomb, low wall): blocks movement, gives cover
 * difficult  costs extra movement
 * hazard     damaging ground (the encounter says how much)
 */
export type Terrain = 'floor' | 'wall' | 'low' | 'difficult' | 'hazard';

const EPS = 1e-7;

export const key = (x: number, y: number): number => y * 1024 + x;
export const unkey = (k: number): Pt => ({ x: k % 1024, y: Math.floor(k / 1024) });

/** Squares covered by a creature whose top-left square is p and which is n squares wide. */
export function footprint(p: Pt, n: number): Pt[] {
  if (n === 1) return [p];
  const out: Pt[] = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.push({ x: p.x + x, y: p.y + y });
  return out;
}

/** Distance in squares between two footprints (diagonals count as 1). Adjacent = 1, overlapping = 0. */
export function gap(a: Pt, an: number, b: Pt, bn: number): number {
  const dx = Math.max(b.x - (a.x + an - 1), a.x - (b.x + bn - 1), 0);
  const dy = Math.max(b.y - (a.y + an - 1), a.y - (b.y + bn - 1), 0);
  return Math.max(dx, dy);
}

export const DIRS: readonly Pt[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
  { x: -1, y: -1 },
];

export type Sight = 0 | 1 | 2; // 0 = blocked, 1 = seen but in cover, 2 = clear

export class Grid {
  readonly w: number;
  readonly h: number;
  private cells: Terrain[];
  private sightCache = new Map<number, Sight>();

  constructor(rows: readonly (readonly Terrain[])[]) {
    this.h = rows.length;
    this.w = rows[0]?.length ?? 0;
    this.cells = rows.flat();
    if (this.cells.length !== this.w * this.h) throw new Error('Every map row must be the same length');
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  at(x: number, y: number): Terrain {
    return this.inside(x, y) ? (this.cells[y * this.w + x] as Terrain) : 'wall';
  }

  set(x: number, y: number, t: Terrain): void {
    if (!this.inside(x, y)) return;
    this.cells[y * this.w + x] = t;
    this.sightCache.clear();
  }

  solid(x: number, y: number): boolean {
    const t = this.at(x, y);
    return t === 'wall' || t === 'low';
  }

  /** True if a creature n squares wide fits with its top-left square at p (ignores other creatures). */
  fits(p: Pt, n: number): boolean {
    return footprint(p, n).every((c) => this.inside(c.x, c.y) && !this.solid(c.x, c.y));
  }

  /** A diagonal step may not cut the corner of a wall or object. */
  cutsCorner(a: Pt, b: Pt, n = 1): boolean {
    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);
    if (dx === 0 || dy === 0) return false;
    if (n === 1) return this.solid(a.x + dx, a.y) || this.solid(a.x, a.y + dy);
    return !this.fits({ x: a.x + dx, y: a.y }, n) || !this.fits({ x: a.x, y: a.y + dy }, n);
  }

  /** Does the line between two grid corners pass through the inside of a square? */
  private static crosses(x0: number, y0: number, x1: number, y1: number, cx: number, cy: number): boolean {
    let t0 = 0;
    let t1 = 1;
    const dx = x1 - x0;
    const dy = y1 - y0;
    for (const [p, q] of [
      [-dx, x0 - (cx + EPS)],
      [dx, cx + 1 - EPS - x0],
      [-dy, y0 - (cy + EPS)],
      [dy, cy + 1 - EPS - y0],
    ] as const) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
        if (t0 >= t1) return false;
      }
    }
    return true;
  }

  private lineBlock(x0: number, y0: number, x1: number, y1: number): 'none' | 'low' | 'wall' {
    let worst: 'none' | 'low' | 'wall' = 'none';
    const lx = Math.min(x0, x1);
    const hx = Math.max(x0, x1);
    const ly = Math.min(y0, y1);
    const hy = Math.max(y0, y1);
    for (let y = ly; y < Math.max(hy, ly + 1); y++)
      for (let x = lx; x < Math.max(hx, lx + 1); x++) {
        const t = this.at(x, y);
        if (t !== 'wall' && t !== 'low') continue;
        if (lx === hx || ly === hy) continue; // running along an edge is not blocked by one side alone
        if (!Grid.crosses(x0, y0, x1, y1, x, y)) continue;
        if (t === 'wall') return 'wall';
        worst = 'low';
      }
    // A line along a grid edge is blocked only when both sides are solid.
    const edge = (a: Terrain, b: Terrain): void => {
      const s = (t: Terrain): boolean => t === 'wall' || t === 'low';
      if (s(a) && s(b)) worst = a === 'wall' && b === 'wall' ? 'wall' : worst === 'wall' ? 'wall' : 'low';
    };
    if (lx === hx) for (let y = ly; y < hy; y++) edge(this.at(lx - 1, y), this.at(lx, y));
    else if (ly === hy) for (let x = lx; x < hx; x++) edge(this.at(x, ly - 1), this.at(x, ly));
    else {
      // Passing exactly between two walls that touch at a corner is blocked.
      const steps = Math.max(hx - lx, hy - ly) * 1;
      for (let i = 1; i < steps; i++) {
        const X = x0 + ((x1 - x0) * i) / steps;
        const Y = y0 + ((y1 - y0) * i) / steps;
        if (Math.abs(X - Math.round(X)) > EPS || Math.abs(Y - Math.round(Y)) > EPS) continue;
        const vx = Math.round(X);
        const vy = Math.round(Y);
        const down = (x1 - x0) * (y1 - y0) > 0;
        const a = down ? this.at(vx, vy - 1) : this.at(vx - 1, vy - 1);
        const b = down ? this.at(vx - 1, vy) : this.at(vx, vy);
        edge(a, b);
      }
    }
    return worst;
  }

  /**
   * Line of effect between two single squares, corner to corner. Clear if some corner of the
   * first square sees at least 3 corners of the second; cover if it sees fewer.
   */
  private cellSight(a: Pt, b: Pt): Sight {
    if (a.x === b.x && a.y === b.y) return 2;
    const ka = key(a.x, a.y);
    const kb = key(b.x, b.y);
    // Cover depends on who is looking, so each direction is remembered separately.
    const k = ka * 1048576 + kb;
    const cached = this.sightCache.get(k);
    if (cached !== undefined) return cached;
    let best: Sight = 0;
    if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1 && !this.cutsBothCorners(a, b)) best = 2;
    else
      for (let i = 0; i < 4 && best < 2; i++) {
        let clear = 0;
        let any = false;
        for (let j = 0; j < 4; j++) {
          const r = this.lineBlock(a.x + (i & 1), a.y + (i >> 1), b.x + (j & 1), b.y + (j >> 1));
          if (r === 'none') clear++;
          if (r !== 'wall') any = true;
        }
        if (clear >= 3) best = 2;
        else if (any) best = 1;
      }
    this.sightCache.set(k, best);
    return best;
  }

  private cutsBothCorners(a: Pt, b: Pt): boolean {
    if (a.x === b.x || a.y === b.y) return false;
    return this.at(b.x, a.y) === 'wall' && this.at(a.x, b.y) === 'wall';
  }

  /** Best line of effect between two footprints. */
  sight(a: Pt, an: number, b: Pt, bn: number): Sight {
    let best: Sight = 0;
    for (const p of footprint(a, an))
      for (const q of footprint(b, bn)) {
        const s = this.cellSight(p, q);
        if (s === 2) return 2;
        if (s > best) best = s;
      }
    return best;
  }

  /** Squares within r of a footprint that can be reached by line of effect from it. */
  burst(p: Pt, n: number, r: number): Pt[] {
    const out: Pt[] = [];
    for (let y = p.y - r; y < p.y + n + r; y++)
      for (let x = p.x - r; x < p.x + n + r; x++)
        if (this.inside(x, y) && this.at(x, y) !== 'wall' && this.sight(p, n, { x, y }, 1) > 0) out.push({ x, y });
    return out;
  }

  /** An s by s block of squares, minus walls. */
  cube(p: Pt, s: number): Pt[] {
    return footprint(p, s).filter((c) => this.inside(c.x, c.y) && this.at(c.x, c.y) !== 'wall');
  }

  /** Every place an s-cube can go when one of its squares must be within `range` and in line of effect of a footprint. */
  cubesWithin(from: Pt, n: number, s: number, range: number): Array<{ at: Pt; cells: Pt[] }> {
    const ok = new Set<number>();
    for (let y = from.y - range; y < from.y + n + range; y++)
      for (let x = from.x - range; x < from.x + n + range; x++)
        if (this.inside(x, y) && this.at(x, y) !== 'wall' && this.sight(from, n, { x, y }, 1) > 0) ok.add(key(x, y));
    const out: Array<{ at: Pt; cells: Pt[] }> = [];
    for (let y = -s + 1; y < this.h; y++)
      for (let x = -s + 1; x < this.w; x++) {
        const cells = this.cube({ x, y }, s);
        if (cells.length === s * s && cells.some((c) => ok.has(key(c.x, c.y)))) out.push({ at: { x, y }, cells });
      }
    return out;
  }

  /**
   * Straight lines `len` long and `width` wide that start next to a footprint, in the 8 directions.
   * The line stops at walls.
   */
  linesFrom(from: Pt, n: number, len: number, width: number): Array<{ at: Pt; cells: Pt[] }> {
    const out: Array<{ at: Pt; cells: Pt[] }> = [];
    for (const start of this.ring(from, n))
      for (const d of DIRS) {
        const nx = start.x + d.x;
        const ny = start.y + d.y;
        if (gap(from, n, { x: nx, y: ny }, 1) <= gap(from, n, start, 1)) continue; // must head away
        const cells: Pt[] = [];
        for (let i = 0; i < len; i++) {
          const c = { x: start.x + d.x * i, y: start.y + d.y * i };
          if (this.at(c.x, c.y) === 'wall') break;
          for (let k = 0; k < width; k++) {
            const side = d.x !== 0 && d.y !== 0 ? { x: c.x + k, y: c.y } : { x: c.x + k * Math.abs(d.y), y: c.y + k * Math.abs(d.x) };
            if (this.at(side.x, side.y) !== 'wall') cells.push(side);
          }
        }
        if (cells.length) out.push({ at: start, cells });
      }
    return out;
  }

  /** Open squares touching a footprint. */
  ring(p: Pt, n: number): Pt[] {
    const out: Pt[] = [];
    for (let y = p.y - 1; y <= p.y + n; y++)
      for (let x = p.x - 1; x <= p.x + n; x++) {
        if (x >= p.x && x < p.x + n && y >= p.y && y < p.y + n) continue;
        if (this.inside(x, y) && !this.solid(x, y)) out.push({ x, y });
      }
    return out;
  }
}

export interface Reach {
  cost: number;
  path: Pt[]; // squares entered, in order
}

/**
 * Cheapest way to every square within `budget`. `step` returns the cost of one step, or Infinity if
 * it is not allowed. Ties always break the same way, so results never vary between runs.
 */
export function reachable(from: Pt, budget: number, step: (a: Pt, b: Pt) => number): Map<number, Reach> {
  const best = new Map<number, Reach>();
  best.set(key(from.x, from.y), { cost: 0, path: [] });
  const open: Pt[][] = [[from]]; // buckets by cost
  for (let c = 0; c <= budget; c++) {
    const bucket = open[c];
    if (!bucket) continue;
    for (const p of bucket) {
      const here = best.get(key(p.x, p.y)) as Reach;
      if (here.cost !== c) continue;
      for (const d of DIRS) {
        const q = { x: p.x + d.x, y: p.y + d.y };
        const s = step(p, q);
        const nc = c + s;
        if (!(nc <= budget)) continue;
        const kq = key(q.x, q.y);
        const old = best.get(kq);
        if (old && old.cost <= nc) continue;
        best.set(kq, { cost: nc, path: [...here.path, q] });
        (open[nc] ??= []).push(q);
      }
    }
  }
  return best;
}

/** Reads a map drawn as text rows. */
export function parseMap(rows: readonly string[], legend: Record<string, Terrain>): Terrain[][] {
  return rows.map((r, y) =>
    [...r].map((ch, x) => {
      const t = legend[ch];
      if (!t) throw new Error(`Map square ${x},${y}: no legend entry for "${ch}"`);
      return t;
    }),
  );
}
