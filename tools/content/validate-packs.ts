/**
 * Checks on the content packs: maps are the right shape, everyone starts on open ground, every monster
 * and hero exists in that rules mode, and nothing private has slipped into the repository.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, unknown>;
const TERRAIN = new Set(['floor', 'wall', 'low', 'difficult', 'hazard']);

const ids = (file: string): Set<string> => new Set(((JSON.parse(readFileSync(file, 'utf8')) as Json)['items'] as Json[]).map((x) => String(x['id'])));

/** Every creature an encounter places, whatever shape that mode's groups have. */
function placed(enc: Json): Array<{ monster: string; at: [number, number] }> {
  const out: Array<{ monster: string; at: [number, number] }> = [];
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(visit);
    else if (x && typeof x === 'object') {
      const o = x as Json;
      if (typeof o['monster'] === 'string') out.push({ monster: o['monster'], at: o['at'] as [number, number] });
      if (typeof o['squad'] === 'string') for (const at of o['at'] as Array<[number, number]>) out.push({ monster: o['squad'], at });
      Object.entries(o).forEach(([k, v]) => k !== 'at' && visit(v));
    }
  };
  visit(enc['groups'] ?? enc['foes']);
  return out;
}

export function checkEncounter(enc: Json, monsters: Set<string>, where: string): string[] {
  const errors: string[] = [];
  const map = enc['map'] as string[] | undefined;
  const legend = enc['legend'] as Record<string, string> | undefined;
  if (!Array.isArray(map) || !map.length || !legend) return [`${where}: needs a map and a legend`];
  for (const [k, t] of Object.entries(legend)) if (!TERRAIN.has(t)) errors.push(`${where}: legend "${k}" is "${t}", which is not a kind of ground`);
  map.forEach((r, y) => {
    if (r.length !== map[0]?.length) errors.push(`${where}: map row ${y} has ${r.length} squares, row 0 has ${map[0]?.length}`);
    for (const ch of r) if (!legend[ch]) errors.push(`${where}: map row ${y} uses "${ch}", which the legend doesn't explain`);
  });
  const taken = new Map<string, string>();
  const stand = (who: string, at: [number, number]): void => {
    const t = legend[map[at[1]]?.[at[0]] ?? ''];
    if (t !== 'floor' && t !== 'difficult') errors.push(`${where}: ${who} starts at ${at.join(',')}, which is ${t ?? 'off the map'}`);
    const k = at.join();
    if (taken.has(k)) errors.push(`${where}: ${who} and ${taken.get(k)} both start at ${k}`);
    taken.set(k, who);
  };
  (enc['heroStarts'] as Array<[number, number]>).forEach((at, i) => stand(`hero ${i + 1}`, at));
  for (const p of placed(enc)) {
    if (!monsters.has(p.monster)) errors.push(`${where}: no monster "${p.monster}" in this rules mode`);
    stand(p.monster, p.at);
  }
  if (!placed(enc).length) errors.push(`${where}: nobody to fight`);
  return errors;
}

/** Files git would publish. Empty when this isn't a git checkout. */
export function trackedFiles(root: string): string[] {
  try {
    return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

export function validatePacks(root: string, tracked = trackedFiles(root)): { errors: string[]; count: number } {
  const errors = tracked.filter((f) => f.startsWith('packs-private/')).map((f) => `${f}: private pack files must never be in the repository. Take it out of git`);
  let count = 0;
  for (const home of ['packs', 'packs-private']) {
    if (!existsSync(join(root, home))) continue;
    for (const d of readdirSync(join(root, home), { withFileTypes: true }).filter((x) => x.isDirectory())) {
      const at = `${home}/${d.name}`;
      const file = join(root, at, 'pack.json');
      if (!existsSync(file)) {
        errors.push(`${at}: has no pack.json`);
        continue;
      }
      count++;
      const pack = JSON.parse(readFileSync(file, 'utf8')) as Json;
      if (pack['id'] !== d.name) errors.push(`${at}/pack.json: id "${String(pack['id'])}" must match the folder name`);
      if (typeof pack['public'] !== 'boolean') errors.push(`${at}/pack.json: say whether it is public: true or false`);
      else if (home === 'packs' && !pack['public']) errors.push(`${at}: is marked private, so it belongs in packs-private/`);
      for (const [mode, f] of Object.entries((pack['encounters'] as Record<string, string> | undefined) ?? {})) {
        const path = join(root, at, f);
        const data = join(root, 'content/modes', mode, 'monsters.json');
        if (!existsSync(path)) errors.push(`${at}/pack.json: ${f} is missing`);
        else if (!existsSync(data)) errors.push(`${at}/pack.json: there is no monster list for "${mode}"`);
        else errors.push(...checkEncounter(JSON.parse(readFileSync(path, 'utf8')) as Json, ids(data), `${at}/${f}`));
      }
    }
  }
  return { errors, count };
}
