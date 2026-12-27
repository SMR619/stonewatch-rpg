/** Draw Steel game data, as our importer writes it from the Draw Steel data files. */

export type Char = 'M' | 'A' | 'R' | 'I' | 'P';
export const CHARS: readonly Char[] = ['M', 'A', 'R', 'I', 'P'];
export const CHAR_NAMES: Record<Char, string> = { M: 'Might', A: 'Agility', R: 'Reason', I: 'Intuition', P: 'Presence' };

export type ConditionId = 'bleeding' | 'dazed' | 'frightened' | 'grabbed' | 'prone' | 'restrained' | 'slowed' | 'taunted' | 'weakened';
export const CONDITION_IDS: readonly ConditionId[] = ['bleeding', 'dazed', 'frightened', 'grabbed', 'prone', 'restrained', 'slowed', 'taunted', 'weakened'];

/** save = a saving throw at the end of each of the target's turns; eot = end of the target's next turn; stays = until removed. */
export type Ends = 'save' | 'eot' | 'stays';

export type PotencyValue = number | 'weak' | 'average' | 'strong';

export interface Potency {
  char: Char;
  value: PotencyValue;
}

/** One piece of a power roll result. */
export type TierPart =
  | { k: 'damage'; n: number; dice?: [number, number]; chars?: Char[]; types?: string[]; pot?: Potency }
  | { k: 'move'; how: 'push' | 'pull' | 'slide'; n: number; plus?: Char; vertical?: boolean; pot?: Potency }
  | { k: 'cond'; ids: ConditionId[]; ends: Ends; cantStand?: boolean; pot?: Potency }
  | { k: 'weakness'; n: number; type?: string; ends: Ends; pot?: Potency }
  | { k: 'baneNext'; what: 'power roll' | 'strike'; pot?: Potency }
  | { k: 'none' }
  /** Text the parser doesn't turn into rules by itself. Needs a script before the ability can be used. */
  | { k: 'text'; text: string; pot?: Potency };

export interface Distance {
  melee?: number;
  ranged?: number;
  burst?: number;
  aura?: number;
  cube?: { size: number; within: number };
  line?: { length: number; width: number; within: number };
  wall?: { squares: number; within: number };
  self?: boolean;
  special?: boolean;
}

export interface TargetSpec {
  who: 'creature' | 'enemy' | 'ally' | 'self' | 'special';
  /** 'each' = everyone in the area; 'perMinion' = one per minion in the squad. */
  count: number | 'each' | 'perMinion';
  orSelf?: boolean;
  andSelf?: boolean;
}

export type ActionType = 'main' | 'maneuver' | 'move' | 'triggered' | 'freeTriggered' | 'freeManeuver' | 'none' | 'villain';

export interface Ability {
  id: string;
  name: string;
  flavor?: string;
  action: ActionType;
  signature: boolean;
  /** Heroic Resource or Malice. */
  cost?: number;
  keywords: string[];
  distance: Distance;
  distanceText: string;
  target: TargetSpec;
  targetText: string;
  trigger?: string;
  roll?: { chars: Char[]; flat?: number; tiers: [TierPart[], TierPart[], TierPart[]]; text: [string, string, string] };
  /** Rules text besides the power roll. */
  effects: Array<{ name?: string; cost?: string; text: string }>;
  /** Kit abilities already include their kit's bonuses. */
  kitIncluded?: boolean;
  /** The official id this came from. */
  source: string;
}

export interface MonsterData {
  id: string;
  name: string;
  level: number;
  organization: string;
  role: string;
  ev: number;
  keywords: string[];
  size: string;
  speed: number;
  movement: string[];
  stamina: number;
  stability: number;
  freeStrike: number;
  chars: Record<Char, number>;
  immunities: Record<string, number>;
  weaknesses: Record<string, number>;
  withCaptain?: string;
  abilities: Ability[];
  traits: Array<{ name: string; text: string }>;
  source: string;
}

export interface KitData {
  id: string;
  name: string;
  equipment: string;
  stamina: number;
  speed: number;
  stability: number;
  disengage: number;
  meleeDamage: [number, number, number];
  rangedDamage: [number, number, number];
  meleeDistance: number;
  rangedDistance: number;
  signature: Ability;
  source: string;
}

export interface HeroData {
  id: string;
  name: string;
  classId: string;
  className: string;
  subclass: string;
  ancestry: string;
  level: number;
  sprite: string;
  size: string;
  chars: Record<Char, number>;
  baseSpeed: number;
  classStamina: number;
  recoveries: number;
  resource: string;
  kits: string[];
  abilities: string[];
  /** Built-in features the rules module knows by id, with the wording shown to the player. */
  features: Array<{ id: string; name: string; text: string; stamina?: number; stability?: number; speed?: number; recoveries?: number; disengage?: number }>;
}
