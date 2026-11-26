import Phaser from 'phaser';
import { ART_HEIGHT, ART_SCALE, ART_WIDTH, OUTPUT_HEIGHT, OUTPUT_WIDTH } from '../core/display';
import { GAME_TITLE, GAME_VERSION } from '../core/version';

/**
 * Placeholder title screen. Shows the two-layer setup every screen will use:
 * - an art layer drawn at 320x200 and zoomed exactly 4x (chunky pixels)
 * - a text layer drawn at full 1280x800 (sharp letters)
 */
export class TitleScreen extends Phaser.Scene {
  constructor() {
    super('title');
  }

  create(): void {
    // Art layer: a 320x200 frame in art pixels, shown through a 4x camera.
    const art = this.add.container(0, 0);
    const frame = this.add.graphics();
    frame.fillStyle(0x1a1a2e, 1).fillRect(0, 0, ART_WIDTH, ART_HEIGHT);
    frame.lineStyle(1, 0xc8a24a, 1).strokeRect(4.5, 4.5, ART_WIDTH - 9, ART_HEIGHT - 9);
    art.add(frame);

    const artCam = this.cameras.main;
    artCam.setZoom(ART_SCALE).centerOn(ART_WIDTH / 2, ART_HEIGHT / 2);
    artCam.setRoundPixels(true);

    // Text layer: drawn at output resolution by a second camera with no zoom.
    const textLayer = this.add.container(ART_WIDTH * 10, 0);
    const title = this.add
      .text(OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2 - 40, GAME_TITLE, {
        fontFamily: 'monospace',
        fontSize: '48px',
        color: '#e8d48b',
      })
      .setOrigin(0.5);
    const prompt = this.add
      .text(OUTPUT_WIDTH / 2, OUTPUT_HEIGHT / 2 + 40, `Phase 0 skeleton  v${GAME_VERSION}`, {
        fontFamily: 'monospace',
        fontSize: '24px',
        color: '#b0b0c8',
      })
      .setOrigin(0.5);
    textLayer.add([title, prompt]);

    const uiCam = this.cameras.add(0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    uiCam.setScroll(ART_WIDTH * 10, 0);
    artCam.ignore(textLayer);
    uiCam.ignore(art);

    // Hook for automated browser tests: proves the scene finished building.
    (window as unknown as { __GAME_READY__?: boolean }).__GAME_READY__ = true;
  }
}
