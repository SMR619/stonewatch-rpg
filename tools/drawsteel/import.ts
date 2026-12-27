/**
 * Turns the Draw Steel data files into the game's own data.
 *
 *   npx tsx tools/drawsteel/import.ts <folder with en/unified/json>          writes content/modes/drawsteel/*.json
 *   npx tsx tools/drawsteel/import.ts <folder> --report                      only reports how much of the books the parser understands
 *
 * Source: github.com/SteelCompendium/data-unified, published under the DRAW STEEL Creator License.
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { clean, readAbility, slug, type RawAbility } from '../../src/rules/drawsteel/parse';
import type { Ability, KitData, MonsterData } from '../../src/rules/drawsteel/types';

const root = process.argv[2];
if (!root) throw new Error('Give the folder that holds en/unified/json');
const base = join(root, 'en/unified/json');
const outDir = join(import.meta.dirname, '../../content/modes/drawsteel');

type Raw = Record<string, unknown>;
const read = (p: string): Raw => JSON.parse(readFileSync(p, 'utf8')) as Raw;
function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((n) => {
      const f = join(dir, n);
      return statSync(f).isDirectory() ? files(f) : n.endsWith('.json') ? [f] : [];
    });
}
const num = (v: unknown): number => {
  const m = String(v ?? '').match(/-?\d+/);
  return m ? Number(m[0]) : 0;
};
const triple = (v: unknown): [number, number, number] => {
  const m = [...String(v ?? '').matchAll(/[+-]?\d+/g)].map((x) => Number(x[0]));
  return [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0];
};
function typed(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const list = Array.isArray(v) ? v : v ? [v] : [];
  for (const item of list) for (const m of clean(String(item)).toLowerCase().matchAll(/([a-z]+) (\d+)/g)) out[m[1] as string] = Number(m[2]);
  return out;
}

export function monster(raw: Raw): MonsterData {
  const features = (raw['features'] ?? []) as Array<RawAbility & { feature_type: string; effects?: Array<{ effect?: string }> }>;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => clean(String(x))) : v ? clean(String(v)).split(/,\s*/) : []);
  const scc = String((raw['metadata'] as Raw)['scc'] ?? '');
  const out: MonsterData = {
    id: slug(String(raw['name'])),
    name: clean(String(raw['name'])),
    level: num(raw['level']),
    organization: String(raw['organization'] ?? ''),
    role: String(raw['role'] ?? ''),
    ev: num(raw['ev']),
    keywords: list(raw['keywords']),
    size: String(raw['size']),
    speed: num(raw['speed']),
    movement: list(raw['movement']).map((s) => s.toLowerCase()),
    stamina: num(raw['stamina']),
    stability: num(raw['stability']),
    freeStrike: num(raw['free_strike']),
    chars: { M: num(raw['might']), A: num(raw['agility']), R: num(raw['reason']), I: num(raw['intuition']), P: num(raw['presence']) },
    immunities: typed(raw['immunities']),
    weaknesses: typed(raw['weaknesses']),
    abilities: features.filter((f) => f.feature_type === 'ability').map((f) => readAbility(f, `${scc}#${slug(f.name)}`)),
    traits: features
      .filter((f) => f.feature_type !== 'ability')
      .map((f) => ({ name: clean(f.name), text: (f.effects ?? []).map((e) => clean(e.effect ?? '')).join(' ') })),
    source: scc,
  };
  if (raw['with_captain']) out.withCaptain = clean(String(raw['with_captain']));
  return out;
}

function kit(raw: Raw): KitData {
  const sig = readAbility(raw['signature_ability'] as RawAbility, String(raw['scc']) + '#signature');
  sig.kitIncluded = true;
  sig.signature = true;
  sig.action = 'main';
  return {
    id: slug(String(raw['name'])),
    name: String(raw['name']),
    equipment: clean(String(raw['equipment_text'] ?? '')),
    stamina: num(raw['stamina_bonus']),
    speed: num(raw['speed_bonus']),
    stability: num(raw['stability_bonus']),
    disengage: num(raw['disengage_bonus']),
    meleeDamage: triple(raw['melee_damage_bonus']),
    rangedDamage: triple(raw['ranged_damage_bonus']),
    meleeDistance: num(raw['melee_distance_bonus']),
    rangedDistance: num(raw['ranged_distance_bonus']),
    signature: sig,
    source: String(raw['scc']),
  };
}

const abilityFiles = files(join(base, 'feature/ability'));
const monsterFiles = files(join(base, 'monster')).filter((f) => f.includes('/statblock/') || read(f)['type'] === 'statblock');

if (process.argv.includes('--report')) {
  let tiers = 0;
  let understood = 0;
  const count = (a: Ability): void => {
    for (const t of a.roll?.tiers ?? []) {
      tiers++;
      if (t.every((p) => p.k !== 'text')) understood++;
    }
  };
  for (const f of abilityFiles) count(readAbility(read(f) as unknown as RawAbility));
  const heroTiers = tiers;
  const heroOk = understood;
  const ms = monsterFiles.map((f) => monster(read(f)));
  for (const m of ms) m.abilities.forEach(count);
  console.log(`Hero abilities: ${abilityFiles.length} files, ${heroOk}/${heroTiers} power roll results read as rules (${((100 * heroOk) / heroTiers).toFixed(1)}%)`);
  console.log(`Monsters: ${ms.length} stat blocks, ${understood - heroOk}/${tiers - heroTiers} power roll results read as rules (${((100 * (understood - heroOk)) / (tiers - heroTiers)).toFixed(1)}%)`);
} else {
  // The abilities, kits and monsters the first fight uses.
  const want: Record<string, string[]> = JSON.parse(readFileSync(join(import.meta.dirname, 'first-fight.json'), 'utf8')) as Record<string, string[]>;
  const abilities = (want['abilities'] ?? []).map((p) => {
    const f = join(base, 'feature/ability', p + '.json');
    return readAbility(read(f) as unknown as RawAbility);
  });
  const kits = (want['kits'] ?? []).map((p) => kit(read(join(base, 'kit', p + '.json'))));
  const monsters = (want['monsters'] ?? []).map((p) => {
    const m = monster(read(join(base, 'monster', p + '.json')));
    return m;
  });
  const conditions = files(join(base, 'condition')).map((f) => {
    const c = read(f);
    return { id: slug(String(c['name'])), name: String(c['name']), text: clean(String(c['content'])) };
  });
  const put = (name: string, items: unknown): void => writeFileSync(join(outDir, name), JSON.stringify(items, null, 1) + '\n');
  put('abilities.json', { items: abilities });
  put('kits.json', { items: kits });
  put('monsters.json', { items: monsters });
  put('conditions.json', { items: conditions });
  console.log(`Wrote ${abilities.length} abilities, ${kits.length} kits, ${monsters.length} monsters, ${conditions.length} conditions`);
}
