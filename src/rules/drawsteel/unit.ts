import type { Pt } from '../../core/grid';
import type { Side } from '../../core/decisions';
import { HEROES, KITS, ABILITIES, MONSTERS, must } from './data';
import type { Ability, Char, ConditionId, HeroData, KitData, MonsterData } from './types';

/** Conditions from the book plus the small lasting effects single abilities create. */
export type EffectId =
  | ConditionId
  | 'cant_stand'
  | 'damage_weakness'
  | 'bane_next_roll'
  | 'bane_next_strike'
  | 'edge_next_roll'
  | 'aided'
  | 'defending'
  | 'violence'
  | 'reckless'
  | 'reckless_safe'
  | 'speed_bonus';

export interface Effect {
  id: EffectId;
  /** Who caused it. */
  src?: string;
  /** save / eot / stays as on the ability; srcStart = until the start of the source's next turn; round = end of round. */
  ends: 'save' | 'eot' | 'stays' | 'srcStart' | 'round' | 'turn';
  n?: number;
  type?: string;
}

export interface Squad {
  id: string;
  label: string;
  per: number;
  max: number;
  pool: number;
  captain?: string;
}

export interface Unit {
  id: string;
  name: string;
  side: Side;
  title: string;
  sprite: string;
  pos: Pt;
  /** Squares wide. */
  n: number;
  /** 1T=0, 1S=1, 1M=2, 1L=3, size 2=4, size 3=5 ... for comparing sizes. */
  sizeRank: number;
  sizeText: string;
  level: number;
  chars: Record<Char, number>;
  baseSpeed: number;
  stability: number;
  disengage: number;
  stamina: number;
  max: number;
  temp: number;
  dead: boolean;
  effects: Effect[];
  abilities: Ability[];
  acted: boolean;
  triggerUsed: boolean;
  immunities: Record<string, number>;
  weaknesses: Record<string, number>;

  // Heroes
  hero?: HeroData;
  kits: KitData[];
  resourceName: string;
  resource: number;
  surges: number;
  recoveries: number;
  recoveryValue: number;
  /** Ferocity high mark for this turn: Growing Ferocity lasts until the end of the turn. */
  growth: number;
  marked?: string; // tactician: id of the creature marked
  judged?: string; // censor: id of the creature judged
  persist: Array<{ ability: string; value: number; target?: string }>;
  hidden: boolean;
  /** Stops asking about small hits etc.: once-per-fight and once-per-round notes. */
  fight: Set<string>;
  round: Set<string>;
  turn: Set<string>;
  damageThisTurn: number;
  /** Creatures that have damaged this one since the end of its last turn. */
  hurtBy: Set<string>;

  // Foes
  monster?: MonsterData;
  freeStrike: number;
  squad?: string;
  group?: string;
}

export function sizeRank(size: string): number {
  const m = size.match(/^(\d+)([TSML])?/);
  const n = Number(m?.[1] ?? 1);
  if (n > 1) return 2 + n;
  return { T: 0, S: 1, M: 2, L: 3 }[m?.[2] ?? 'M'] ?? 2;
}

export function sizeSquares(size: string): number {
  return Number(size.match(/^\d+/)?.[0] ?? 1);
}

const blank = (): Pick<
  Unit,
  'effects' | 'acted' | 'triggerUsed' | 'dead' | 'temp' | 'surges' | 'growth' | 'persist' | 'hidden' | 'fight' | 'round' | 'turn' | 'damageThisTurn' | 'hurtBy'
> => ({
  effects: [],
  acted: false,
  triggerUsed: false,
  dead: false,
  temp: 0,
  surges: 0,
  growth: 0,
  persist: [],
  hidden: false,
  fight: new Set(),
  round: new Set(),
  turn: new Set(),
  damageThisTurn: 0,
  hurtBy: new Set(),
});

const best = (a: readonly number[], b: readonly number[]): [number, number, number] => {
  const sum = (x: readonly number[]): number => x.reduce((p, q) => p + q, 0);
  const w = sum(b) > sum(a) ? b : a;
  return [w[0] ?? 0, w[1] ?? 0, w[2] ?? 0];
};

export function makeHero(id: string, pos: Pt, victories = 0): Unit {
  const h = must(HEROES, id, 'hero');
  const kits = h.kits.map((k) => must(KITS, k, 'kit'));
  const kitMax = (f: (k: KitData) => number): number => kits.reduce((m, k) => Math.max(m, f(k)), 0);
  const feat = (f: 'stamina' | 'stability' | 'speed' | 'recoveries' | 'disengage'): number => h.features.reduce((s, x) => s + (x[f] ?? 0), 0);
  const max = h.classStamina + kitMax((k) => k.stamina) + feat('stamina');
  const immunities: Record<string, number> = {};
  if (h.features.some((f) => f.id === 'corruption_immunity')) immunities['corruption'] = h.level + 2;
  return {
    ...blank(),
    id,
    name: h.name,
    side: 'heroes',
    title: `${h.ancestry} ${h.className}`,
    sprite: h.sprite,
    pos,
    n: sizeSquares(h.size),
    sizeRank: sizeRank(h.size),
    sizeText: h.size,
    level: h.level,
    chars: { ...h.chars },
    baseSpeed: h.baseSpeed + kitMax((k) => k.speed) + feat('speed'),
    stability: kitMax((k) => k.stability) + feat('stability'),
    disengage: 1 + kitMax((k) => k.disengage) + feat('disengage'),
    stamina: max,
    max,
    // Kit signature abilities come after the class's own.
    abilities: [
      ...h.abilities.map((a) => must(ABILITIES, a, 'ability')),
      ...kits.map((k) => k.signature),
    ],
    immunities,
    weaknesses: {},
    hero: h,
    kits,
    resourceName: h.resource,
    resource: victories,
    recoveries: h.recoveries + feat('recoveries'),
    recoveryValue: Math.floor(max / 3),
    freeStrike: 0,
  };
}

export function kitDamage(u: Unit, mode: 'melee' | 'ranged'): [number, number, number] {
  return u.kits.reduce<[number, number, number]>((m, k) => best(m, mode === 'melee' ? k.meleeDamage : k.rangedDamage), [0, 0, 0]);
}

export function kitDistance(u: Unit, mode: 'melee' | 'ranged'): number {
  return u.kits.reduce((m, k) => Math.max(m, mode === 'melee' ? k.meleeDistance : k.rangedDistance), 0);
}

export function makeFoe(id: string, monsterId: string, name: string, pos: Pt, group: string, squad?: string): Unit {
  const m = must(MONSTERS, monsterId, 'monster');
  return {
    ...blank(),
    id,
    name,
    side: 'foes',
    title: `${m.organization} ${m.role}`.trim(),
    sprite: `foe_${m.id}`,
    pos,
    n: sizeSquares(m.size),
    sizeRank: sizeRank(m.size),
    sizeText: m.size,
    level: m.level,
    chars: { ...m.chars },
    baseSpeed: m.speed,
    stability: m.stability,
    disengage: 1,
    stamina: m.stamina,
    max: m.stamina,
    abilities: m.abilities,
    immunities: { ...m.immunities },
    weaknesses: { ...m.weaknesses },
    kits: [],
    resourceName: 'malice',
    resource: 0,
    recoveries: 0,
    recoveryValue: Math.floor(m.stamina / 3),
    monster: m,
    freeStrike: m.freeStrike,
    group,
    ...(squad ? { squad } : {}),
  };
}
