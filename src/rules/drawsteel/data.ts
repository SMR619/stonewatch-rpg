import abilitiesJson from '../../../content/modes/drawsteel/abilities.json';
import conditionsJson from '../../../content/modes/drawsteel/conditions.json';
import heroesJson from '../../../content/modes/drawsteel/heroes.json';
import kitsJson from '../../../content/modes/drawsteel/kits.json';
import monstersJson from '../../../content/modes/drawsteel/monsters.json';
import type { Ability, HeroData, KitData, MonsterData } from './types';

const index = <T extends { id: string }>(items: unknown): Map<string, T> => new Map((items as T[]).map((x) => [x.id, x]));

export const ABILITIES = index<Ability>(abilitiesJson.items);
export const KITS = index<KitData>(kitsJson.items);
export const MONSTERS = index<MonsterData>(monstersJson.items);
export const HEROES = index<HeroData>(heroesJson.items);
export const CONDITION_TEXT = new Map((conditionsJson.items as Array<{ id: string; name: string; text: string }>).map((c) => [c.id, c]));

export function must<T>(map: Map<string, T>, id: string, what: string): T {
  const v = map.get(id);
  if (!v) throw new Error(`No ${what} called "${id}" in the Draw Steel data`);
  return v;
}
