import type { RulesModule } from '../../core/runner';
import { DrawSteelBattle, type DrawSteelSetup } from './sim';

export const drawSteel: RulesModule<DrawSteelSetup> = {
  id: 'drawsteel',
  name: 'Draw Steel',
  notice: 'This game is an independent product published under the DRAW STEEL Creator License and is not affiliated with MCDM Productions, LLC. DRAW STEEL © 2024 MCDM Productions, LLC.',
  create: (setup, rng) => new DrawSteelBattle(setup, rng),
};
