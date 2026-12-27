/**
 * Pulls the D&D 5.5 rules data a fight needs out of a copy of the 5e.tools data, keeping only entries
 * marked as part of SRD 5.2.1 (free under CC BY 4.0). Anything else is refused.
 *   npx tsx tools/dnd55/import.ts <path to 5etools data folder>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, unknown>;
const root = process.argv[2];
if (!root) throw new Error('Give the path of the 5e.tools data folder');
const pick = JSON.parse(readFileSync(new URL('./picks.json', import.meta.url), 'utf8')) as Record<'monsters' | 'weapons' | 'armor' | 'spells' | 'conditions' | 'masteries', string[]>;
const read = (file: string): Json => JSON.parse(readFileSync(join(root, file), 'utf8')) as Json;

export function clean(s: string): string {
  return s
    .replace(/\{@atkr ([^}]*)\}/g, (_m, k: string) => (k === 'm' ? 'Melee attack:' : k === 'r' ? 'Ranged attack:' : 'Melee or ranged attack:'))
    .replace(/\{@hit (-?\d+)\}/g, (_m, n: string) => (Number(n) < 0 ? n : `+${n}`))
    .replace(/\{@h\}/g, 'Hit: ')
    .replace(/\{@actTrigger\}/g, 'Trigger:')
    .replace(/\{@actResponse\}/g, 'Response:')
    .replace(/\{@dc (\d+)\}/g, 'DC $1')
    .replace(/\{@\w+ ([^{}]*)\}/g, (_m, body: string) => {
      const p = body.split('|');
      return (p[2] || p[0] || '').replace(/ \[[^\]]*\]$/, '');
    });
}
function flat(e: unknown): string[] {
  if (typeof e === 'string') return [clean(e)];
  if (Array.isArray(e)) return e.flatMap(flat);
  if (e && typeof e === 'object') {
    const o = e as Json;
    const inner = flat(o['entries'] ?? o['items'] ?? o['entry'] ?? []);
    return typeof o['name'] === 'string' && inner.length ? [`${o['name']}: ${inner[0]}`, ...inner.slice(1)] : inner;
  }
  return [];
}
function find(list: Json[], names: string[], source: string): Json[] {
  return names.map((n) => {
    const x = list.find((i) => i['name'] === n && i['source'] === source);
    if (!x) throw new Error(`${n} not found`);
    if (x['srd52'] !== true) throw new Error(`${n} is not in SRD 5.2.1, so it can't be used`);
    return x;
  });
}
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const mod = (n: number): number => Math.floor((n - 10) / 2);
const TYPES: Record<string, string> = { S: 'slashing', P: 'piercing', B: 'bludgeoning' };
const SIZE: Record<string, number> = { T: 1, S: 1, M: 1, L: 2, H: 3, G: 4 };
const XP: Record<string, number> = { '0': 10, '1/8': 25, '1/4': 50, '1/2': 100, '1': 200, '2': 450, '3': 700, '4': 1100, '5': 1800 };

/** Reads "Melee attack: +4, reach 5 ft. Hit: 5 (1d6 + 2) Slashing damage, plus 2 (1d4) Slashing damage if ..." */
function readAttack(name: string, text: string): Json | null {
  const m = /^(Melee or ranged|Melee|Ranged) attack: \+(\d+), (.*?)\. Hit: (.*)$/.exec(text);
  if (!m) return null;
  const reach = /reach (\d+)/.exec(m[3] as string);
  const range = /range (\d+)(?:\/(\d+))?/.exec(m[3] as string);
  const hits = [...(m[4] as string).matchAll(/\d+ \((\d+)d(\d+)(?: \+ (\d+))?\) (\w+) damage( if the attack roll had Advantage)?/g)];
  const parts = hits.map((h) => ({ count: Number(h[1]), die: Number(h[2]), plus: Number(h[3] ?? 0), type: (h[4] as string).toLowerCase(), ...(h[5] ? { ifAdvantage: true } : {}) }));
  if (!parts.length) throw new Error(`Can't read the damage of ${name}: ${text}`);
  return { id: slug(name), name, toHit: Number(m[2]), ...(reach ? { reach: Number(reach[1]) / 5 } : {}), ...(range ? { range: Number(range[1]) / 5, long: Number(range[2] ?? range[1]) / 5 } : {}), damage: parts, text };
}

const monsters = find(read('bestiary/bestiary-xmm.json')['monster'] as Json[], pick.monsters, 'XMM').map((m) => {
  const mods = Object.fromEntries(['str', 'dex', 'con', 'int', 'wis', 'cha'].map((a) => [a, mod(m[a] as number)]));
  const act = (k: string): Array<{ name: string; text: string }> => ((m[k] as Json[] | undefined) ?? []).map((a) => ({ name: clean(String(a['name'])), text: flat(a['entries']).join(' ') }));
  const actions = act('action');
  const cr = String(m['cr']);
  return {
    id: slug(String(m['name'])), name: m['name'], cr, xp: XP[cr], size: SIZE[(m['size'] as string[])[0] as string], sizeCode: (m['size'] as string[])[0],
    kind: `${{ S: 'Small', M: 'Medium', L: 'Large' }[(m['size'] as string[])[0] as string]} ${typeof m['type'] === 'string' ? m['type'] : (m['type'] as Json)['type']}`,
    ac: (m['ac'] as number[])[0], hp: (m['hp'] as Json)['average'], speed: ((m['speed'] as Json)['walk'] as number) / 5, mods,
    init: (mods['dex'] as number) + (((m['initiative'] as Json | undefined)?.['proficiency'] as number | undefined) ?? 0) * 2,
    stealth: Number((m['skill'] as Json | undefined)?.['stealth'] ?? mods['dex']),
    attacks: actions.map((a) => readAttack(a.name, a.text)).filter(Boolean),
    multiattack: actions.some((a) => a.name === 'Multiattack') ? 2 : 1,
    traits: [...act('trait'), ...actions.filter((a) => a.name === 'Multiattack'), ...act('bonus'), ...act('reaction')],
  };
});

const base = read('items-base.json');
const items = base['baseitem'] as Json[];
const props = (i: Json): string[] => ((i['property'] as string[] | undefined) ?? []).map((p) => p.split('|')[0] as string);
const weapons = find(items, pick.weapons, 'XPHB').map((i) => {
  const [count, die] = String(i['dmg1']).split('d').map(Number);
  const [near, far] = String(i['range'] ?? '').split('/').map(Number);
  const p = props(i);
  return {
    id: slug(String(i['name'])), name: i['name'], count, die, type: TYPES[String(i['dmgType'])], mastery: ((i['mastery'] as string[])[0] as string).split('|')[0]?.toLowerCase(),
    ...(p.includes('F') ? { finesse: true } : {}), ...(p.includes('L') ? { light: true } : {}), ...(p.includes('A') ? { ammunition: true } : {}), ...(near ? { range: near / 5, long: (far ?? near) / 5 } : {}),
  };
});
const armor = find(items, pick.armor, 'XPHB').map((i) => ({ id: slug(String(i['name'])), name: i['name'], ac: i['ac'], kind: { LA: 'light', MA: 'medium', HA: 'heavy', S: 'shield' }[String(i['type']).split('|')[0] as string] }));
const masteries = find(base['itemMastery'] as Json[], pick.masteries, 'XPHB').map((i) => ({ id: slug(String(i['name'])), name: i['name'], text: flat(i['entries']).join(' ') }));
const spells = find(read('spells/spells-xphb.json')['spell'] as Json[], pick.spells, 'XPHB').map((s) => {
  const t = (s['time'] as Json[])[0] as Json;
  const dur = (s['duration'] as Json[])[0] as Json;
  return { id: slug(String(s['name'])), name: s['name'], level: s['level'], time: t['unit'], ...(dur['concentration'] ? { concentration: true } : {}), range: ((s['range'] as Json)['distance'] as Json | undefined)?.['amount'] ? (((s['range'] as Json)['distance'] as Json)['amount'] as number) / 5 : 1, text: flat(s['entries']) };
});
const conditions = find(read('conditionsdiseases.json')['condition'] as Json[], pick.conditions, 'XPHB').map((c) => ({ id: slug(String(c['name'])), name: c['name'], text: flat(c['entries']).slice(1).join(' ') }));

const LICENSE = 'From SRD 5.2.1 by Wizards of the Coast LLC, CC BY 4.0. Written by tools/dnd55/import.ts: edit the picks, not this file.';
const save = (name: string, rows: unknown[]): void => writeFileSync(`content/modes/dnd55/${name}.json`, `${JSON.stringify({ note: LICENSE, items: rows }, null, 1)}\n`);
save('monsters', monsters);
save('weapons', weapons);
save('armor', armor);
save('masteries', masteries);
save('spells', spells);
save('conditions', conditions);
console.log({ monsters: monsters.length, weapons: weapons.length, armor: armor.length, spells: spells.length, conditions: conditions.length });
