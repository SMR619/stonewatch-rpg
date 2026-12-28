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
  /** What this mode calls its kinds of action. */
  slotNames: { main: string; maneuver: string; move: string; free: string };
  /** Said when an action uses up the big one instead. */
  usesMain?: string;
  /** Wording of the setting that offers small extras on every hit, if the mode has them. */
  askLabel?: string;
  /** Lines for the end of the fight. */
  won: string;
  lost: string;
}
