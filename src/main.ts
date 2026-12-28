import Phaser from 'phaser';
import { OUTPUT_HEIGHT, OUTPUT_WIDTH } from './core/display';
import { BootScreen } from './screens/BootScreen';
import { TitleScreen } from './screens/TitleScreen';

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: OUTPUT_WIDTH,
  height: OUTPUT_HEIGHT,
  backgroundColor: '#0b0b12',
  pixelArt: true,
  roundPixels: true,
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [BootScreen, TitleScreen],
});

export default game;
