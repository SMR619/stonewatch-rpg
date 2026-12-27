/** Rules modes that can run a fight today, and what the start screen needs to know about each. */
import type { RulesModule } from '../core/runner';

export interface HeroCard {
  id: string;
  name: string;
  /** Ancestry and class. */
  line: string;
  /** What this hero is good at, in a few words. */
  job: string;
  sprite: string;
}

export interface Difficulty {
  id: string;
  label: string;
  note: string;
}

export interface FightMode<Setup = unknown> {
  module: RulesModule<Setup>;
  /** Bump when a rules change would make old saves replay differently. */
  revision: number;
  roster: HeroCard[];
  minParty: number;
  maxParty: number;
  defaultParty: string[];
  difficulties: Difficulty[];
  setup(party: string[], difficulty: string): Setup;
  encounterName: string;
  howTo: string[];
}
