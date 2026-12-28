/**
 * Reads the wording Draw Steel uses in ability blocks and turns it into rules the engine can run.
 * The book is very regular, so one small grammar covers almost every power roll in Heroes and
 * Monsters. Anything it doesn't recognize becomes { k: 'text' } so nothing is silently dropped.
 */
import type { Ability, ActionType, Char, ConditionId, Distance, Ends, Potency, PotencyValue, TargetSpec, TierPart } from './types';
import { CONDITION_IDS } from './types';

export const DAMAGE_TYPES = ['acid', 'cold', 'corruption', 'fire', 'holy', 'lightning', 'poison', 'psychic', 'sonic'] as const;

/** Drops the data files' reference links and bold marks: "[prone](scc...)" becomes "prone". */
export function clean(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\(scc[^)]*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/[\u2010-\u2012\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };

function chars(list: string): Char[] | undefined {
  const m = list.toUpperCase().match(/\b[MARIP]\b/g);
  return m ? ([...new Set(m)] as Char[]) : undefined;
}

function ends(text: string): Ends {
  if (/save ends/i.test(text)) return 'save';
  if (/\bEoT\b/i.test(text)) return 'eot';
  return 'stays';
}

function potencyValue(s: string): PotencyValue {
  const l = s.toLowerCase();
  return l === 'weak' || l === 'average' || l === 'strong' ? l : Number(l);
}

function parsePart(raw: string): TierPart[] {
  let s = raw.trim().replace(/\.$/, '');
  if (!s || /^no effect$/i.test(s)) return [{ k: 'none' }];
  let pot: Potency | undefined;
  const pm = s.match(/^(?:if the target has )?([MARIP])\s*<\s*(weak|average|strong|-?\d+)\s*,?\s*/i);
  if (pm) {
    pot = { char: (pm[1] as string).toUpperCase() as Char, value: potencyValue(pm[2] as string) };
    s = s.slice(pm[0].length);
  }
  const withPot = <T extends TierPart>(p: T): T => (pot ? { ...p, pot } : p);

  // 6 + M holy damage / 2d6 + 7 + A damage / 5 fire damage
  const types = DAMAGE_TYPES.join('|');
  const dm = s.match(
    new RegExp(`^(?:(\\d+)d(\\d+)\\s*\\+\\s*)?(\\d+)(?:\\s*\\+\\s*((?:[MARIP](?:,\\s*|\\s+or\\s+|,\\s*or\\s+)?)+))?\\s+((?:(?:${types})(?:,\\s*|\\s+or\\s+|,\\s*or\\s+)?)*)\\s*damage$`, 'i'),
  );
  if (dm) {
    const part: TierPart = { k: 'damage', n: Number(dm[3]) };
    if (dm[1]) part.dice = [Number(dm[1]), Number(dm[2])];
    const cs = dm[4] ? chars(dm[4]) : undefined;
    if (cs) part.chars = cs;
    const ts = dm[5]?.toLowerCase().match(new RegExp(types, 'g'));
    if (ts) part.types = [...ts];
    return [withPot(part)];
  }

  const mv = s.match(/^(vertical )?(push|pull|slide) (\d+)(?: \+ ([MARIP]))?$/i);
  if (mv) {
    const part: TierPart = { k: 'move', how: (mv[2] as string).toLowerCase() as 'push' | 'pull' | 'slide', n: Number(mv[3]) };
    if (mv[1]) part.vertical = true;
    if (mv[4]) part.plus = mv[4].toUpperCase() as Char;
    return [withPot(part)];
  }

  // "bleeding and weakened (save ends)", "prone and can't stand (EoT)"
  const cm = s.match(/^([a-z' ,]+?)(?:\s*\((save ends|EoT)\))?$/i);
  if (cm) {
    const words = (cm[1] as string)
      .toLowerCase()
      .replace(/can['’]t stand/g, 'cantstand')
      .split(/,|\band\b/)
      .map((w) => w.trim())
      .filter(Boolean);
    const known = words.every((w) => w === 'cantstand' || (CONDITION_IDS as readonly string[]).includes(w));
    if (known && words.length) {
      const ids = words.filter((w) => w !== 'cantstand') as ConditionId[];
      const e = ends(s);
      const part: TierPart = { k: 'cond', ids, ends: e };
      if (words.includes('cantstand')) part.cantStand = true;
      return [withPot(part)];
    }
  }

  const wk = s.match(new RegExp(`^(?:the target has )?(?:(${types}|damage) )?weakness (\\d+)`, 'i'));
  if (wk && !/\+/.test(s)) {
    const part: TierPart = { k: 'weakness', n: Number(wk[2]), ends: ends(s) };
    const t = wk[1]?.toLowerCase();
    if (t && t !== 'damage') part.type = t;
    return [withPot(part)];
  }

  const bn = s.match(/^the target takes a bane on their next (power roll|strike)$/i);
  if (bn) return [withPot({ k: 'baneNext', what: (bn[1] as string).toLowerCase() as 'power roll' | 'strike' })];

  return [withPot({ k: 'text', text: s })];
}

/** "3 + M damage; push 1" → parts. */
export function parseTier(raw: string): TierPart[] {
  const text = clean(raw);
  const out: TierPart[] = [];
  for (const piece of text.split(/;\s*/)) {
    // "5 damage, 2 fire damage" and "push 3, prone" list several results with commas.
    const bits = piece.split(/,\s*(?=(?:\d+(?:\s*\+\s*[MARIP])?\s+(?:[a-z]+ )?damage|prone\b|grabbed\b|push \d|slide \d|pull \d)(?:\s*$|\s*,))/i);
    if (bits.length > 1 && bits.every((b) => parsePart(b).every((p) => p.k !== 'text'))) for (const b of bits) out.push(...parsePart(b));
    else out.push(...parsePart(piece));
  }
  return out;
}

export function parseRoll(raw: string): { chars: Char[]; flat?: number } {
  const text = clean(raw);
  const flat = text.match(/\+\s*(\d+)\s*$/);
  if (flat) return { chars: [], flat: Number(flat[1]) };
  const out: Char[] = [];
  for (const [name, c] of [
    ['Might', 'M'],
    ['Agility', 'A'],
    ['Reason', 'R'],
    ['Intuition', 'I'],
    ['Presence', 'P'],
  ] as const)
    if (new RegExp(name, 'i').test(text)) out.push(c);
  return { chars: out };
}

export function parseDistance(raw: string): Distance {
  const t = clean(raw);
  const d: Distance = {};
  let m: RegExpMatchArray | null;
  if ((m = t.match(/(\d+)\s*[x×]\s*(\d+) line within (\d+)/i))) d.line = { length: Number(m[1]), width: Number(m[2]), within: Number(m[3]) };
  else if ((m = t.match(/(\d+) cube within (\d+)/i))) d.cube = { size: Number(m[1]), within: Number(m[2]) };
  else if ((m = t.match(/(\d+) wall within (\d+)/i))) d.wall = { squares: Number(m[1]), within: Number(m[2]) };
  else if ((m = t.match(/(\d+) burst/i))) d.burst = Number(m[1]);
  else if ((m = t.match(/(\d+) aura/i))) d.aura = Number(m[1]);
  else {
    if ((m = t.match(/melee (\d+)/i))) d.melee = Number(m[1]);
    if ((m = t.match(/ranged? (\d+)/i))) d.ranged = Number(m[1]);
    if (/^self/i.test(t)) d.self = true;
  }
  if (/special|see below/i.test(t) || Object.keys(d).length === 0) d.special = true;
  return d;
}

export function parseTarget(raw: string): TargetSpec {
  const t = clean(raw).toLowerCase();
  if (/per minion/.test(t)) return { who: /enemy/.test(t) ? 'enemy' : 'creature', count: 'perMinion' };
  if (/^self( and (each|\w+) (ally|allies).*)$/.test(t)) {
    const n = t.match(/and (\w+) all/)?.[1] ?? '';
    return { who: 'ally', count: n === 'each' ? 'each' : (NUMBER_WORDS[n] ?? 1), andSelf: true };
  }
  if (/^self or (one|\w+) (ally|creature)/.test(t)) return { who: /ally/.test(t) ? 'ally' : 'creature', count: 1, orSelf: true };
  if (/^self/.test(t)) return { who: 'self', count: 1 };
  if (/^each /.test(t)) return { who: /enemy/.test(t) ? 'enemy' : /ally/.test(t) ? 'ally' : 'creature', count: 'each' };
  const m = t.match(/^(one|two|three|four|five|six|seven|eight) (?:willing |size \w+ )?(creature|enem|all)/);
  if (m) return { who: m[2] === 'enem' ? 'enemy' : m[2] === 'all' ? 'ally' : 'creature', count: NUMBER_WORDS[m[1] as string] ?? 1 };
  return { who: 'special', count: 1 };
}

export function parseAction(raw: string | undefined): ActionType {
  const t = clean(raw ?? '').toLowerCase();
  if (t.startsWith('main')) return 'main';
  if (t.startsWith('free maneuver')) return 'freeManeuver';
  if (t.startsWith('maneuver')) return 'maneuver';
  if (t.startsWith('move')) return 'move';
  if (t.startsWith('free triggered')) return 'freeTriggered';
  if (t.startsWith('triggered')) return 'triggered';
  return 'none';
}

export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’"“”!?.,]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

interface RawEffect {
  roll?: string;
  tier1?: string;
  tier2?: string;
  tier3?: string;
  effect?: string;
  name?: string;
  cost?: string;
}

export interface RawAbility {
  name: string;
  usage?: string;
  cost?: string;
  ability_type?: string;
  keywords?: string[];
  distance?: string;
  target?: string;
  trigger?: string;
  flavor?: string;
  effects?: RawEffect[] | RawEffect;
  metadata?: { scc?: string | string[] };
}

export function readAbility(raw: RawAbility, source?: string): Ability {
  const effects = Array.isArray(raw.effects) ? raw.effects : raw.effects ? [raw.effects] : [];
  const scc = raw.metadata?.scc;
  const costText = clean(raw.cost ?? '');
  const villain = /villain action/i.test(costText + (raw.ability_type ?? ''));
  const out: Ability = {
    id: slug(clean(raw.name)),
    name: clean(raw.name).replace(/^["“]|["”]$/g, ''),
    action: villain ? 'villain' : parseAction(raw.usage),
    signature: /signature/i.test(raw.ability_type ?? '') || /signature/i.test(costText),
    keywords: (raw.keywords ?? []).map(clean),
    distance: parseDistance(raw.distance ?? 'Special'),
    distanceText: clean(raw.distance ?? ''),
    target: parseTarget(raw.target ?? ''),
    targetText: clean(raw.target ?? ''),
    effects: [],
    source: source ?? (Array.isArray(scc) ? (scc[0] ?? '') : (scc ?? '')),
  };
  if (raw.flavor) out.flavor = clean(raw.flavor);
  if (raw.trigger) out.trigger = clean(raw.trigger);
  const cm = costText.match(/^(\d+)\b/);
  if (cm && !villain) out.cost = Number(cm[1]);
  for (const e of effects) {
    if (e.roll && e.tier1 && e.tier2 && e.tier3) {
      const t: [string, string, string] = [clean(e.tier1), clean(e.tier2), clean(e.tier3)];
      out.roll = { ...parseRoll(e.roll), tiers: [parseTier(t[0]), parseTier(t[1]), parseTier(t[2])], text: t };
    }
    if (e.effect) {
      const item: { name?: string; cost?: string; text: string } = { text: clean(e.effect) };
      if (e.name && e.name !== 'Effect') item.name = clean(e.name);
      if (e.cost) item.cost = clean(e.cost);
      out.effects.push(item);
    }
  }
  return out;
}
