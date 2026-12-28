import Phaser from 'phaser';

/** First scene: will load shared assets. For now it hands straight to the title screen. */
export class BootScreen extends Phaser.Scene {
  constructor() {
    super('boot');
  }

  create(): void {
    this.scene.start('title');
  }
}
