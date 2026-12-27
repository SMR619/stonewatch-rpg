/** Placeholder ground, walls and props, painted in code from the style bible's colors. */
import { PAL } from './palette';

const { stone, earth, leaf, bone } = PAL;

/** A small repeatable scatter so the same square always looks the same. */
function speckle(x: number, y: number, n: number): number {
  let h = (x * 374761393 + y * 668265263 + n * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

type Ctx = CanvasRenderingContext2D;
const px = (c: Ctx, color: string, x: number, y: number, w = 1, h = 1): void => {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
};

export function paintFloor(c: Ctx, tx: number, ty: number, ox: number, oy: number): void {
  px(c, stone[1], ox, oy, 16, 16);
  // Four worn flagstones per square, laid with offset joints.
  const shade = (n: number): string => (speckle(tx, ty, n) < 0.22 ? '#3D4452' : speckle(tx, ty, n) > 0.85 ? '#30353F' : stone[1]);
  for (let i = 0; i < 4; i++) {
    const x = ox + (i % 2) * 8;
    const y = oy + (i >> 1) * 8;
    px(c, shade(i), x, y, 8, 8);
    px(c, '#2A2F38', x, y + 7, 8, 1);
    px(c, '#2A2F38', x + 7, y, 1, 8);
    px(c, '#414858', x, y, 7, 1);
  }
  for (let i = 0; i < 3; i++) if (speckle(tx, ty, 10 + i) < 0.35) px(c, i === 2 ? leaf[1] : '#2A2F38', ox + Math.floor(speckle(tx, ty, 20 + i) * 14), oy + Math.floor(speckle(tx, ty, 30 + i) * 14), 2, 1);
  if (speckle(tx, ty, 50) < 0.08) {
    px(c, leaf[1], ox + 3, oy + 11, 3, 2);
    px(c, leaf[2], ox + 4, oy + 10, 1, 2);
  }
}

export function paintWall(c: Ctx, tx: number, ty: number, ox: number, oy: number, front: boolean): void {
  // Top of the wall; the lower part shows its face when open ground is in front.
  px(c, stone[2], ox, oy, 16, 16);
  px(c, stone[3], ox, oy, 16, 1);
  for (let i = 0; i < 3; i++) px(c, '#5F667C', ox + Math.floor(speckle(tx, ty, i) * 13), oy + 2 + Math.floor(speckle(tx, ty, i + 5) * 5), 3, 1);
  if (!front) {
    px(c, '#495062', ox, oy + 15, 16, 1);
    return;
  }
  px(c, stone[0], ox, oy + 7, 16, 9);
  for (let r = 0; r < 2; r++)
    for (let k = -1; k < 3; k++) {
      const x = ox + k * 8 + (r % 2) * 4;
      const l = Math.max(ox, x);
      const w = Math.min(ox + 16, x + 7) - l;
      if (w > 0) {
        px(c, speckle(tx * 3 + k, ty * 5 + r, 9) < 0.4 ? '#434A5A' : stone[1], l, oy + 8 + r * 4, w, 3);
        px(c, stone[2], l, oy + 8 + r * 4, w, 1);
      }
    }
}

export function paintPillar(c: Ctx, ox: number, oy: number): void {
  px(c, 'rgba(11,11,18,0.45)', ox + 2, oy + 12, 13, 4);
  px(c, stone[0], ox + 2, oy, 12, 15);
  px(c, stone[3], ox + 3, oy + 1, 10, 4);
  px(c, stone[4], ox + 3, oy + 1, 10, 1);
  px(c, stone[2], ox + 4, oy + 5, 8, 7);
  px(c, stone[3], ox + 5, oy + 5, 2, 7);
  px(c, stone[1], ox + 10, oy + 5, 2, 7);
  px(c, stone[2], ox + 3, oy + 12, 10, 2);
  px(c, stone[3], ox + 3, oy + 12, 10, 1);
}

export function paintCrate(c: Ctx, ox: number, oy: number): void {
  px(c, 'rgba(11,11,18,0.45)', ox + 1, oy + 13, 15, 3);
  px(c, earth[0], ox + 1, oy + 1, 14, 14);
  px(c, earth[3], ox + 2, oy + 2, 12, 5);
  px(c, earth[2], ox + 2, oy + 4, 12, 1);
  px(c, earth[2], ox + 2, oy + 8, 12, 6);
  px(c, earth[1], ox + 2, oy + 10, 12, 1);
  px(c, earth[1], ox + 4, oy + 8, 1, 6);
  px(c, earth[1], ox + 11, oy + 8, 1, 6);
  px(c, earth[4], ox + 2, oy + 2, 12, 1);
}

export function paintRubble(c: Ctx, tx: number, ty: number, ox: number, oy: number): void {
  for (let i = 0; i < 9; i++) {
    const x = ox + 1 + Math.floor(speckle(tx, ty, i) * 11);
    const y = oy + 2 + Math.floor(speckle(tx, ty, i + 40) * 11);
    const big = speckle(tx, ty, i + 80) < 0.45;
    px(c, stone[0], x, y + 1, big ? 5 : 3, big ? 3 : 2);
    px(c, i % 3 === 0 ? bone[0] : stone[3], x, y, big ? 4 : 2, big ? 2 : 1);
    px(c, stone[4], x, y, 1, 1);
  }
}
