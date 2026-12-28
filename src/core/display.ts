/**
 * Display constants. Pure TypeScript, no Phaser imports, so the sim and tests can use them.
 *
 * Art is drawn on a 320x200 canvas (the original Gold Box resolution) and shown at an
 * exact whole-number scale. On the Steam Deck (1280x800) that is exactly 4x.
 * Text and menus are drawn at the full output size so they stay sharp.
 */
export const ART_WIDTH = 320;
export const ART_HEIGHT = 200;
export const OUTPUT_WIDTH = 1280;
export const OUTPUT_HEIGHT = 800;
export const ART_SCALE = OUTPUT_WIDTH / ART_WIDTH; // 4

/** Smallest text height in output pixels (Steam Deck readability target). */
export const MIN_TEXT_PX = 12;

/**
 * Largest whole-number scale at which the 320x200 art fits in a window.
 * Never returns less than 1.
 */
export function integerScaleFor(windowWidth: number, windowHeight: number): number {
  const scale = Math.floor(Math.min(windowWidth / ART_WIDTH, windowHeight / ART_HEIGHT));
  return Math.max(1, scale);
}
