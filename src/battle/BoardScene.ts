/**
 * Draws the battle map and plays events on it. It only knows BattleView and GameEvent, so it works
 * the same for every rules mode. Art pixels are always shown at a whole-number size.
 */
import Phaser from 'phaser';
import type { BattleView, GameEvent, UnitView } from '../core/decisions';
import type { Pt } from '../core/grid';
import { PAL } from '../art/palette';
import { paintSprite, SPRITES } from '../art/sprites';
import { paintCrate, paintFloor, paintPillar, paintRubble, paintWall } from '../art/tiles';

export const TILE = 16;
const num = (hex: string): number => parseInt(hex.slice(1), 16);

export interface Marks {
  /** Squares the acting creature can walk to. */
  moves: Array<Pt & { warn?: boolean }>;
  path: Pt[];
  /** Squares that can be picked. */
  cells: Array<Pt & { bad?: boolean }>;
  /** Shape under the pointer. */
  area: Pt[];
  /** Creatures that can be picked, and the ones already picked. */
  options: string[];
  picked: string[];
  ghost: Pt | null;
  cursor: Pt | null;
}
export const noMarks = (): Marks => ({ moves: [], path: [], cells: [], area: [], options: [], picked: [], ghost: null, cursor: null });

interface Token {
  box: Phaser.GameObjects.Container;
  img: Phaser.GameObjects.Image;
  base: Phaser.GameObjects.Graphics;
  bar: Phaser.GameObjects.Graphics;
  u: UnitView;
}

/** Tiny 5x5 marks over a creature's head: one picture per kind of trouble, so color is never the only clue. */
const GLYPHS: Record<string, { c: string; rows: string[] }> = {
  Bleeding: { c: PAL.blood[3], rows: ['..x..', '..x..', '.xxx.', '.xxx.', '..x..'] },
  Dazed: { c: PAL.gold[3], rows: ['x.x.x', '.xxx.', 'xx.xx', '.xxx.', 'x.x.x'] },
  Frightened: { c: PAL.magic[4], rows: ['..x..', '..x..', '..x..', '.....', '..x..'] },
  Grabbed: { c: PAL.earth[4], rows: ['x.x.x', 'x.x.x', 'xxxxx', '.xxx.', '.xxx.'] },
  Prone: { c: PAL.stone[4], rows: ['..x..', '..x..', 'x.x.x', '.xxx.', '..x..'] },
  Restrained: { c: PAL.stone[4], rows: ['.xxx.', 'x...x', 'xxxxx', 'x...x', '.xxx.'] },
  Slowed: { c: PAL.water[4], rows: ['xxxxx', '.x.x.', '..x..', '.x.x.', 'xxxxx'] },
  Taunted: { c: PAL.blood[4], rows: ['x...x', '.x.x.', '..x..', '.x.x.', 'x...x'] },
  Weakened: { c: PAL.leaf[4], rows: ['.....', 'x...x', '.x.x.', '..x..', '.....'] },
  Marked: { c: PAL.gold[2], rows: ['.xxx.', 'x...x', 'x.x.x', 'x...x', '.xxx.'] },
  Judged: { c: PAL.gold[4], rows: ['..x..', 'xxxxx', '..x..', '..x..', '..x..'] },
  Hidden: { c: PAL.stone[4], rows: ['.....', '.xxx.', 'x.x.x', '.xxx.', '.....'] },
  Dying: { c: PAL.bone[4], rows: ['.xxx.', 'x.x.x', 'xxxxx', '.xxx.', '.x.x.'] },
};
const OTHER = { c: PAL.bone[3], rows: ['.....', '..x..', '.xxx.', '..x..', '.....'] };
const GROUP_COLORS = [PAL.blood[3], PAL.water[3], PAL.gold[2], PAL.magic[3]];

export class BoardScene extends Phaser.Scene {
  private tokens = new Map<string, Token>();
  private marks!: Phaser.GameObjects.Graphics;
  private zones!: Phaser.GameObjects.Graphics;
  private over!: Phaser.GameObjects.Graphics;
  private groundKey = '';
  private groups = new Map<string, number>();
  private pulse = 0;
  private current: Marks = noMarks();
  cols = 1;
  rows = 1;
  zoom = 4;
  /** Larger is quicker. */
  pace = 1;
  /** Called with a creature or square and some words to float above it. */
  floater: (at: Pt, text: string, tone: 'hurt' | 'heal' | 'good' | 'bad') => void = () => undefined;
  onReady: () => void = () => undefined;

  constructor() {
    super('board');
  }

  create(): void {
    for (const id of Object.keys(SPRITES)) this.texture(`s:${id}`, TILE, TILE, (c) => paintSprite(c, id));
    this.zones = this.add.graphics().setDepth(5);
    this.marks = this.add.graphics().setDepth(10);
    this.over = this.add.graphics().setDepth(900);
    this.cameras.main.setRoundPixels(true);
    this.onReady();
  }

  private texture(id: string, w: number, h: number, paint: (c: CanvasRenderingContext2D) => void): void {
    if (this.textures.exists(id)) this.textures.remove(id);
    const t = this.textures.createCanvas(id, w, h);
    if (!t) return;
    paint(t.context);
    t.refresh();
    t.setFilter(Phaser.Textures.FilterMode.NEAREST);
  }

  override update(time: number): void {
    const p = Math.floor(time / 260) % 4;
    if (p !== this.pulse) {
      this.pulse = p;
      this.drawOver();
      for (const t of this.tokens.values()) if (!t.u.dead) t.img.y = t.u.isTurn && p % 2 === 1 ? -1 : 0;
    }
  }

  // ------------------------------------------------------------------ camera

  /** The canvas is `w` by `h` real screen pixels. */
  view(w: number, h: number, zoom: number): void {
    this.zoom = zoom;
    this.scale.resize(w, h);
    this.cameras.main.setSize(w, h).setZoom(zoom).setOrigin(0, 0);
    this.scrollTo(this.cameras.main.scrollX, this.cameras.main.scrollY);
  }

  /** Scroll in art pixels, kept so the map never leaves the window. */
  scrollTo(x: number, y: number): void {
    const cam = this.cameras.main;
    const fit = (v: number, span: number, map: number): number => {
      const seen = span / this.zoom;
      if (seen >= map) return -(seen - map) / 2;
      return Math.max(0, Math.min(map - seen, v));
    };
    const snap = (v: number): number => Math.round(v * this.zoom) / this.zoom;
    cam.setScroll(snap(fit(x, cam.width, this.cols * TILE)), snap(fit(y, cam.height, this.rows * TILE)));
  }

  panBy(dx: number, dy: number): void {
    const cam = this.cameras.main;
    this.scrollTo(cam.scrollX - dx / this.zoom, cam.scrollY - dy / this.zoom);
  }

  centerOn(p: Pt): void {
    const cam = this.cameras.main;
    this.scrollTo((p.x + 0.5) * TILE - cam.width / this.zoom / 2, (p.y + 0.5) * TILE - cam.height / this.zoom / 2);
  }

  /** Brings a square into view without moving the map more than needed. */
  show(p: Pt, margin = 2): void {
    const cam = this.cameras.main;
    const vw = cam.width / this.zoom;
    const vh = cam.height / this.zoom;
    const m = margin * TILE;
    let x = cam.scrollX;
    let y = cam.scrollY;
    if (p.x * TILE - m < x) x = p.x * TILE - m;
    if ((p.x + 1) * TILE + m > x + vw) x = (p.x + 1) * TILE + m - vw;
    if (p.y * TILE - m < y) y = p.y * TILE - m;
    if ((p.y + 1) * TILE + m > y + vh) y = (p.y + 1) * TILE + m - vh;
    this.scrollTo(x, y);
  }

  /** Screen pixel (inside the canvas) to square. */
  pick(px: number, py: number): Pt | null {
    const cam = this.cameras.main;
    const x = Math.floor((px / this.zoom + cam.scrollX) / TILE);
    const y = Math.floor((py / this.zoom + cam.scrollY) / TILE);
    return x < 0 || y < 0 || x >= this.cols || y >= this.rows ? null : { x, y };
  }

  /** Top-left corner of a square in canvas pixels. */
  place(p: Pt): Pt {
    const cam = this.cameras.main;
    return { x: (p.x * TILE - cam.scrollX) * this.zoom, y: (p.y * TILE - cam.scrollY) * this.zoom };
  }

  // ------------------------------------------------------------------ the picture

  private ground(v: BattleView): void {
    const k = v.terrain.map((r) => r.join()).join('|');
    if (k === this.groundKey) return;
    this.groundKey = k;
    this.rows = v.terrain.length;
    this.cols = v.terrain[0]?.length ?? 1;
    const at = (x: number, y: number): string => v.terrain[y]?.[x] ?? 'wall';
    const id = 'ground';
    this.children.getByName(id)?.destroy();
    this.texture(id, this.cols * TILE, this.rows * TILE, (c) => {
      for (let y = 0; y < this.rows; y++)
        for (let x = 0; x < this.cols; x++) {
          const t = at(x, y);
          const ox = x * TILE;
          const oy = y * TILE;
          const alone = t === 'wall' && ![at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)].includes('wall');
          if (t === 'wall' && !alone) {
            paintWall(c, x, y, ox, oy, at(x, y + 1) !== 'wall', at(x, y - 1) !== 'wall');
            continue;
          }
          paintFloor(c, x, y, ox, oy);
          if (at(x, y - 1) === 'wall' || at(x, y - 1) === 'low') {
            c.fillStyle = 'rgba(11,11,18,0.35)';
            c.fillRect(ox, oy, TILE, 3);
          }
          if (alone) paintPillar(c, ox, oy);
          else if (t === 'low') paintCrate(c, ox, oy);
          else if (t === 'difficult') paintRubble(c, x, y, ox, oy);
          else if (t === 'hazard') {
            c.fillStyle = PAL.blood[1];
            for (let i = 0; i < 16; i += 4) c.fillRect(ox + i, oy + ((i * 7) % 13), 3, 2);
          }
        }
    });
    this.add.image(0, 0, id).setOrigin(0, 0).setName(id).setDepth(0);
  }

  /** Makes the picture match the rules exactly. */
  sync(v: BattleView): void {
    this.ground(v);
    const seen = new Set<string>();
    for (const u of v.units) {
      if (u.group && !this.groups.has(u.group)) this.groups.set(u.group, this.groups.size);
      seen.add(u.id);
      let t = this.tokens.get(u.id);
      if (!t) {
        const base = this.add.graphics();
        const img = this.add.image(0, 0, `s:${u.sprite}`).setOrigin(0, 0).setScale(u.size);
        const bar = this.add.graphics();
        t = { box: this.add.container(0, 0, [base, img, bar]), img, base, bar, u };
        this.tokens.set(u.id, t);
      }
      t.u = u;
      t.box.setPosition(u.x * TILE, u.y * TILE).setDepth(20 + u.y + (u.isTurn ? 0.5 : 0)).setAlpha(u.dead ? 0 : u.statuses.some((s) => s.name === 'Hidden') ? 0.55 : 1).setVisible(!u.dead);
      if (u.side === 'heroes' && u.acted && !u.isTurn) t.img.setTint(0x8c8ca0);
      else t.img.clearTint();
      this.paintToken(t);
    }
    for (const [id, t] of this.tokens)
      if (!seen.has(id)) {
        t.box.destroy();
        this.tokens.delete(id);
      }
    this.zones.clear();
    for (const z of v.zones) {
      const c = num(z.color);
      for (const p of z.cells) {
        this.zones.fillStyle(c, 0.28).fillRect(p.x * TILE, p.y * TILE, TILE, TILE);
        this.zones.fillStyle(c, 0.7);
        for (const [dx, dy] of [[3, 4], [10, 2], [6, 10], [12, 12]] as const) this.zones.fillRect(p.x * TILE + dx, p.y * TILE + dy, 2, 1);
      }
    }
  }

  private paintToken(t: Token): void {
    const { u, base, bar } = t;
    const w = TILE * u.size;
    base.clear();
    base.fillStyle(0x0b0b12, 0.45).fillRect(2, w - 3, w - 4, 3).fillRect(1, w - 2, w - 2, 1);
    if (u.group) base.fillStyle(num(GROUP_COLORS[(this.groups.get(u.group) ?? 0) % GROUP_COLORS.length] as string), 1).fillRect(1, w - 1, w - 2, 1);
    else base.fillStyle(num(u.side === 'heroes' ? PAL.gold[2] : PAL.blood[2]), 1).fillRect(3, w - 1, w - 6, 1);
    bar.clear();
    const frac = Math.max(0, Math.min(1, u.hp / u.maxHp));
    const full = w - 2;
    const color = u.side === 'heroes' ? (u.state === 'dying' ? PAL.blood[3] : u.state ? PAL.gold[2] : PAL.leaf[4]) : u.state ? PAL.gold[2] : PAL.blood[3];
    bar.fillStyle(0x0b0b12, 1).fillRect(0, -3, w, 3);
    bar.fillStyle(num(PAL.stone[1]), 1).fillRect(1, -2, full, 1);
    if (u.hp > 0) bar.fillStyle(num(color), 1).fillRect(1, -2, Math.max(1, Math.round(full * frac)), 1);
    if (u.temp) bar.fillStyle(num(PAL.water[4]), 1).fillRect(1, -3, Math.max(1, Math.min(full, Math.round((full * u.temp) / u.maxHp))), 1);
    // Up to three marks over the head.
    const marks = [...new Map(u.statuses.filter((s) => GLYPHS[s.name] || !s.good).map((s) => [GLYPHS[s.name] ?? OTHER, s])).keys()].slice(0, 3);
    marks.forEach((g, i) => {
      const ox = i * 6 - 1;
      bar.fillStyle(0x0b0b12, 0.8).fillRect(ox, -10, 7, 7);
      bar.fillStyle(num(g.c), 1);
      g.rows.forEach((r, y) => [...r].forEach((ch, x) => ch === 'x' && bar.fillRect(ox + 1 + x, -9 + y, 1, 1)));
    });
  }

  setMarks(m: Marks): void {
    this.current = m;
    const g = this.marks;
    g.clear();
    for (const c of m.moves) this.square(g, c, c.warn ? PAL.gold[2] : PAL.water[3], c.warn ? 0.22 : 0.3, 0.55);
    for (const c of m.moves)
      if (c.warn) {
        const x = c.x * TILE + 12;
        const y = c.y * TILE + 2;
        g.fillStyle(num(PAL.gold[3]), 1).fillRect(x, y, 1, 3).fillRect(x, y + 4, 1, 1);
      }
    for (const c of m.cells) this.square(g, c, c.bad ? PAL.blood[3] : PAL.water[4], 0.3, 0.7);
    for (const c of m.area) this.square(g, c, PAL.gold[2], 0.42, 0.9);
    for (const c of m.path) g.fillStyle(num(PAL.text), 0.95).fillRect(c.x * TILE + 6, c.y * TILE + 6, 4, 4);
    this.drawOver();
  }

  private square(g: Phaser.GameObjects.Graphics, c: Pt, color: string, fill: number, edge: number): void {
    const x = c.x * TILE;
    const y = c.y * TILE;
    g.fillStyle(num(color), fill).fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
    g.fillStyle(num(color), edge).fillRect(x + 1, y + 1, 3, 1).fillRect(x + 1, y + 1, 1, 3).fillRect(x + TILE - 4, y + TILE - 2, 3, 1).fillRect(x + TILE - 2, y + TILE - 4, 1, 3);
  }

  private corners(g: Phaser.GameObjects.Graphics, x: number, y: number, w: number, color: string, out: number): void {
    const a = x - out;
    const b = y - out;
    const s = w + out * 2;
    g.fillStyle(num(color), 1);
    for (const [cx, cy, dx, dy] of [[a, b, 1, 1], [a + s - 1, b, -1, 1], [a, b + s - 1, 1, -1], [a + s - 1, b + s - 1, -1, -1]] as const) {
      g.fillRect(dx > 0 ? cx : cx - 3, cy, 4, 1);
      g.fillRect(cx, dy > 0 ? cy : cy - 3, 1, 4);
    }
  }

  private drawOver(): void {
    const g = this.over;
    if (!g) return;
    g.clear();
    const out = this.pulse % 2;
    const m = this.current;
    for (const id of m.options) {
      const t = this.tokens.get(id);
      if (t && !m.picked.includes(id)) this.corners(g, t.box.x, t.box.y, TILE * t.u.size, t.u.side === 'foes' ? PAL.blood[4] : PAL.gold[3], out);
    }
    for (const id of m.picked) {
      const t = this.tokens.get(id);
      if (!t) continue;
      this.corners(g, t.box.x, t.box.y, TILE * t.u.size, PAL.text, 0);
      this.corners(g, t.box.x, t.box.y, TILE * t.u.size, PAL.gold[3], 1);
    }
    if (m.ghost) this.corners(g, m.ghost.x * TILE, m.ghost.y * TILE, TILE, PAL.water[4], 0);
    if (m.cursor) this.corners(g, m.cursor.x * TILE, m.cursor.y * TILE, TILE, PAL.text, 1);
  }

  // ------------------------------------------------------------------ events

  private wait(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms / this.pace));
  }

  private tween(target: object, props: object, ms: number): Promise<void> {
    return new Promise((done) => {
      const d = Math.max(1, ms / this.pace);
      this.tweens.add({ targets: target, ...props, duration: d });
      // A hidden tab stops tweens; the timer makes sure the fight never hangs on one.
      setTimeout(done, d);
    });
  }

  private at(id: string): Pt {
    const t = this.tokens.get(id);
    return t ? { x: Math.round(t.box.x / TILE), y: Math.round(t.box.y / TILE) } : { x: 0, y: 0 };
  }

  async play(e: GameEvent): Promise<void> {
    if (e.t === 'step') {
      const t = this.tokens.get(e.id);
      if (!t) return;
      const last = e.path.at(-1);
      if (!last) return;
      this.show(last);
      if (e.how === 'teleport') {
        await this.tween(t.box, { alpha: 0 }, 130);
        t.box.setPosition(last.x * TILE, last.y * TILE);
        await this.tween(t.box, { alpha: 1 }, 130);
      } else
        for (const p of e.path) {
          t.box.setDepth(20 + p.y);
          await this.tween(t.box, { x: p.x * TILE, y: p.y * TILE }, e.how === 'forced' ? 55 : 95);
        }
      t.box.setPosition(last.x * TILE, last.y * TILE);
    } else if (e.t === 'strike') await this.strike(e);
    else if (e.t === 'area') {
      const g = this.add.graphics().setDepth(850);
      const c = num(e.color ?? PAL.blood[4]);
      const mid = e.cells[Math.floor(e.cells.length / 2)];
      if (mid) this.show(mid);
      for (const p of e.cells) {
        g.fillStyle(c, 0.6).fillRect(p.x * TILE, p.y * TILE, TILE, TILE);
        g.fillStyle(0xffffff, 0.7).fillRect(p.x * TILE + ((p.x * 7 + p.y * 3) % 12), p.y * TILE + ((p.x * 5 + p.y * 11) % 12), 3, 3);
      }
      await this.tween(g, { alpha: 0 }, 420);
      g.destroy();
    } else if (e.t === 'damage') {
      const t = this.tokens.get(e.id);
      if (!t) return;
      t.u = { ...t.u, hp: e.hp, temp: e.temp };
      this.paintToken(t);
      this.floater(this.at(e.id), e.n > 0 ? `-${e.n}` : 'no damage', 'hurt');
      if (e.n > 0) {
        t.img.setTint(0xffffff).setTintMode(Phaser.TintModes.FILL);
        await this.wait(70);
        t.img.setTintMode(Phaser.TintModes.MULTIPLY).clearTint();
      }
      await this.wait(150);
    } else if (e.t === 'heal') {
      const t = this.tokens.get(e.id);
      if (!t) return;
      t.u = { ...t.u, hp: e.hp, temp: e.temp };
      this.paintToken(t);
      if (e.n) this.floater(this.at(e.id), `+${e.n}`, 'heal');
      await this.wait(200);
    } else if (e.t === 'status') {
      this.floater(this.at(e.id), e.text, e.good ? 'good' : 'bad');
      await this.wait(170);
    } else if (e.t === 'down') {
      const t = this.tokens.get(e.id);
      if (!t) return;
      await this.tween(t.box, { alpha: 0 }, 240);
      t.box.setVisible(false);
    } else if (e.t === 'turn') {
      const t = this.tokens.get(e.id);
      if (t) this.show(this.at(e.id), 3);
      await this.wait(t?.u.side === 'foes' ? 160 : 0);
    }
  }

  private async strike(e: Extract<GameEvent, { t: 'strike' }>): Promise<void> {
    const a = this.tokens.get(e.id);
    if (!a) return;
    const from = { x: a.box.x, y: a.box.y };
    const color = num(e.color ?? PAL.bone[4]);
    this.show(this.at(e.id));
    for (const id of e.targets) {
      const b = this.tokens.get(id);
      if (!b || b === a) continue;
      this.show(this.at(id), 1);
      const dx = b.box.x - from.x;
      const dy = b.box.y - from.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      if (e.style === 'melee') {
        await this.tween(a.box, { x: from.x + (dx / len) * 7, y: from.y + (dy / len) * 7 }, 80);
        const g = this.add.graphics().setDepth(860).setPosition(b.box.x, b.box.y);
        g.fillStyle(color, 1);
        for (let i = 0; i < 12; i++) g.fillRect(2 + i, 13 - i, i > 2 && i < 9 ? 3 : 1, 1);
        void this.tween(g, { alpha: 0 }, 160).then(() => g.destroy());
        await this.tween(a.box, { x: from.x, y: from.y }, 90);
      } else {
        const g = this.add.graphics().setDepth(860).setPosition(from.x + 8, from.y + 8);
        const magic = e.style === 'magic';
        g.fillStyle(color, 1).fillRect(-1, -1, magic ? 4 : 3, magic ? 4 : 2);
        if (magic) g.fillStyle(0xffffff, 1).fillRect(0, 0, 2, 2);
        await this.tween(g, { x: b.box.x + 8, y: b.box.y + 8 }, Math.min(260, 60 + len * 1.6));
        g.destroy();
      }
    }
    a.box.setPosition(from.x, from.y);
  }
}
