import type { Side } from '../../core/decisions';
import type { Pt } from '../../core/grid';
import armor from '../../../content/modes/dnd55/armor.json';
import conditions from '../../../content/modes/dnd55/conditions.json';
import heroes from '../../../content/modes/dnd55/heroes.json';
import masteries from '../../../content/modes/dnd55/masteries.json';
import monsters from '../../../content/modes/dnd55/monsters.json';
import spells from '../../../content/modes/dnd55/spells.json';
import weapons from '../../../content/modes/dnd55/weapons.json';

export type Stat = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
export interface DamagePart { count: number; die: number; plus: number; type: string; ifAdvantage?: boolean }
export interface Attack {
  id: string;
  name: string;
  toHit: number;
  /** Squares. */
  reach?: number;
  range?: number;
  long?: number;
  damage: DamagePart[];
  text: string;
  /** The ability modifier in the damage, for Graze and off-hand attacks. */
  mod?: number;
  mastery?: string;
  finesse?: boolean;
  light?: boolean;
  spell?: boolean;
}
export interface MonsterData {
  id: string; name: string; cr: string; xp: number; size: number; sizeCode: string; kind: string; ac: number; hp: number; speed: number;
  mods: Record<Stat, number>; init: number; stealth: number; attacks: Attack[]; multiattack: number; traits: Array<{ name: string; text: string }>;
}
export interface HeroData {
  id: string; name: string; species: string; class: string; level: number; hitDie: number; sprite: string; sizeCode: string;
  scores: Record<Stat, number>; saves: Stat[]; casting?: Stat; armor: string | null; shield: boolean; weapons: string[]; masteries: string[]; stealth: number;
  features: string[]; uses: Record<string, number>; spells: string[]; slots: number;
}
interface WeaponData { id: string; name: string; count: number; die: number; type: string; mastery: string; finesse?: boolean; light?: boolean; ammunition?: boolean; range?: number; long?: number }
export interface SpellData { id: string; name: string; level: number; time: string; concentration?: boolean; range: number; text: string[] }

const table = <T extends { id: string }>(rows: unknown): Map<string, T> => new Map((rows as T[]).map((r) => [r.id, r]));
export const MONSTERS = table<MonsterData>(monsters.items);
export const HEROES = table<HeroData>(heroes.items);
export const SPELLS = table<SpellData>(spells.items);
export const CONDITIONS = table<{ id: string; name: string; text: string }>(conditions.items);
export const MASTERIES = table<{ id: string; name: string; text: string }>(masteries.items);
export const FEATURES = heroes.features as Record<string, { name: string; text: string }>;
const WEAPONS = table<WeaponData>(weapons.items);
const ARMOR = table<{ id: string; name: string; ac: number; kind: string }>(armor.items);

export type EffectId =
  | 'prone' | 'dodge' | 'disengaged' | 'helped' | 'vex' | 'sap' | 'slow' | 'frost' | 'guided' | 'bless' | 'shield_of_faith' | 'shield' | 'drowsy' | 'asleep';

export interface Effect {
  id: EffectId;
  src: string;
  /** srcStart / srcEnd: until the start / end of the source's next turn. conc: while the source concentrates. */
  ends: 'srcStart' | 'srcEnd' | 'selfTurn' | 'conc' | 'stays';
  /** Set when it was made during the source's own turn, so that turn's end doesn't count. */
  fresh?: boolean;
}

export interface Unit {
  id: string;
  name: string;
  side: Side;
  title: string;
  sprite: string;
  pos: Pt;
  n: number;
  ac: number;
  hp: number;
  max: number;
  temp: number;
  speed: number;
  mods: Record<Stat, number>;
  saves: Record<Stat, number>;
  init: number;
  initRoll: number;
  stealth: number;
  prof: number;
  dc: number;
  dead: boolean;
  acted: boolean;
  reaction: boolean;
  hidden: boolean;
  effects: Effect[];
  attacks: Attack[];
  hero?: HeroData;
  monster?: MonsterData;
  slots: number;
  maxSlots: number;
  uses: Record<string, number>;
  spells: SpellData[];
  concentration: string | null;
  deathOk: number;
  deathBad: number;
  stable: boolean;
  turn: Set<string>;
}

const mod = (score: number): number => Math.floor((score - 10) / 2);
export const signed = (n: number): string => (n < 0 ? `-${-n}` : `+${n}`);
export function must<T>(m: Map<string, T>, id: string): T {
  const x = m.get(id);
  if (!x) throw new Error(`Unknown D&D 5.5 entry "${id}"`);
  return x;
}

const blank = () => ({ temp: 0, initRoll: 0, dead: false, acted: false, reaction: true, hidden: false, effects: [] as Effect[], concentration: null, deathOk: 0, deathBad: 0, stable: false, turn: new Set<string>() });

export function makeHero(id: string, pos: Pt): Unit {
  const h = must(HEROES, id);
  const mods = Object.fromEntries(Object.entries(h.scores).map(([k, v]) => [k, mod(v)])) as Record<Stat, number>;
  const prof = 2 + Math.floor((h.level - 1) / 4);
  const saves = Object.fromEntries(Object.entries(mods).map(([k, v]) => [k, v + (h.saves.includes(k as Stat) ? prof : 0)])) as Record<Stat, number>;
  const body = h.armor ? must(ARMOR, h.armor) : null;
  let ac = body ? body.ac + (body.kind === 'light' ? mods.dex : body.kind === 'medium' ? Math.min(2, mods.dex) : 0) : 10 + mods.dex;
  if (h.features.includes('mage_armor')) ac = 13 + mods.dex;
  if (h.shield) ac += must(ARMOR, 'shield').ac;
  if (h.features.includes('defense') && body) ac += 1;
  // First level gives the whole hit die, later ones the fixed average.
  const max = h.hitDie + (h.level - 1) * (h.hitDie / 2 + 1) + h.level * mods.con + (h.features.includes('dwarven_toughness') ? h.level : 0);
  const attacks: Attack[] = h.weapons.map((w) => {
    const d = must(WEAPONS, w);
    const m = d.ammunition ? mods.dex : d.finesse ? Math.max(mods.str, mods.dex) : mods.str;
    const mastery = h.masteries.includes(d.mastery) ? d.mastery : undefined;
    return {
      id: d.id, name: d.name, toHit: m + prof, mod: m, damage: [{ count: d.count, die: d.die, plus: m, type: d.type }],
      ...(d.ammunition ? {} : { reach: 1 }), ...(d.range ? { range: d.range, long: d.long ?? d.range } : {}), ...(mastery ? { mastery } : {}), ...(d.finesse ? { finesse: true } : {}), ...(d.light ? { light: true } : {}),
      text: `${signed(m + prof)} to hit, ${d.count}d${d.die} ${signed(m)} ${d.type} damage.${mastery ? ` ${must(MASTERIES, mastery).name}: ${must(MASTERIES, mastery).text}` : ''}`,
    };
  });
  const cast = h.casting ? mods[h.casting] : 0;
  return {
    ...blank(), id, name: h.name, side: 'heroes', title: `Level ${h.level} ${h.species} ${h.class}`, sprite: h.sprite, pos, n: 1, ac, hp: max, max, speed: 6, mods, saves, init: mods.dex, stealth: mods.dex + h.stealth, prof, dc: 8 + prof + cast,
    attacks, hero: h, slots: h.slots, maxSlots: h.slots, uses: { ...h.uses }, spells: h.spells.map((s) => must(SPELLS, s)),
  };
}

export function makeFoe(id: string, monster: string, name: string, pos: Pt): Unit {
  const m = must(MONSTERS, monster);
  return {
    ...blank(), id, name, side: 'foes', title: `${m.kind}, challenge ${m.cr}`, sprite: { goblin_minion: 'foe_goblin_stinker', goblin_boss: 'foe_goblin_underboss' }[monster] ?? 'foe_goblin_warrior', pos, n: m.size, ac: m.ac, hp: m.hp, max: m.hp, speed: m.speed,
    mods: m.mods, saves: { ...m.mods }, init: m.init, stealth: m.stealth, prof: 2, dc: 10, attacks: m.attacks, monster: m, slots: 0, maxSlots: 0, uses: {}, spells: [],
  };
}
