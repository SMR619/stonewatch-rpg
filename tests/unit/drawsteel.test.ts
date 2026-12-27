/** Draw Steel rules, each checked against the wording in Draw Steel: Heroes and Draw Steel: Monsters. */
import { describe, expect, it } from 'vitest';
import type { Answer, Decision, Flow } from '../../src/core/decisions';
import { Rng } from '../../src/core/rng';
import { ABILITIES, HEROES, MONSTERS } from '../../src/rules/drawsteel/data';
import { parseTier } from '../../src/rules/drawsteel/parse';
import { SCRIPTS } from '../../src/rules/drawsteel/scripts';
import { DrawSteelBattle, type Encounter, type FoeGroup } from '../../src/rules/drawsteel/sim';
import type { Unit } from '../../src/rules/drawsteel/unit';
import yard from '../../packs/practice-yard/yard-drawsteel.json';

function battle(heroes: string[], foes: Array<[string, number, number]>, map?: string[]): DrawSteelBattle {
  const rows = map ?? Array.from({ length: 12 }, () => '.'.repeat(16));
  const groups: FoeGroup[] = foes.map(([monster, x, y], i) => ({ id: `g${i}`, members: [{ monster, at: [x, y] }] }));
  const enc: Encounter = {
    id: 't', name: 't', intro: '', theme: '', look: {}, map: rows, legend: { '.': 'floor', '#': 'wall', c: 'low', ',': 'difficult' }, heroStarts: [[2, 5], [2, 7], [2, 9], [2, 3]], groups,
  };
  const b = new DrawSteelBattle({ encounter: enc, heroes }, new Rng(1));
  b.current = b.units[0] ?? null;
  return b;
}
const need = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error('missing');
  return x;
};
const foe = (b: DrawSteelBattle, i = 0): Unit => need(b.living('foes')[i]);
const no: Answer = { id: 'no' };
/** Runs a step, answering each question with `f`, or the plainest answer. */
function run<T>(flow: Flow<T>, f: (d: Decision) => Answer | undefined = () => undefined): T {
  let r = flow.next();
  while (!r.done) {
    const d = r.value;
    const plain: Answer = d.kind === 'targets' ? { targets: [need(d.options[0]).id] } : d.kind === 'cell' ? { cell: need(d.cells[0]) } : d.kind === 'area' ? { area: 0 } : d.kind === 'boost' ? { boost: {} } : d.kind === 'turn' ? { end: true } : no;
    r = flow.next(f(d) ?? plain);
  }
  return r.value;
}
const ability = (id: string) => need(ABILITIES.get(id));

describe('power rolls (Heroes, chapter 1)', () => {
  const tier = DrawSteelBattle.tierOf;
  it('splits at 11 or lower, 12 to 16, 17 or higher', () => {
    expect([2, 11, 12, 16, 17, 25].map((n) => tier(n > 18 ? 18 : n, n, 0))).toEqual([1, 1, 2, 2, 3, 3]);
  });
  it('an edge adds 2, a bane takes 2', () => {
    expect(tier(10, 10, 1)).toBe(2);
    expect(tier(15, 15, 1)).toBe(3);
    expect(tier(12, 12, -1)).toBe(1);
  });
  it('double edges and banes move one tier instead', () => {
    expect(tier(5, 5, 2)).toBe(2);
    expect(tier(17, 17, 2)).toBe(3);
    expect(tier(17, 17, -2)).toBe(2);
    expect(tier(5, 5, -2)).toBe(1);
  });
  it('a natural 19 or 20 is always tier 3', () => {
    expect(tier(19, 19 - 5, -2)).toBe(3);
  });
  it('the shown chances add up to 1 and match counting all 100 rolls', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5]]);
    const c = b.tierChances(2, 0);
    expect(c.reduce((x, y) => x + y)).toBeCloseTo(1);
    expect(c[2]).toBeCloseTo(0.21); // 15 or more on 2d10
  });
});

describe('damage', () => {
  it('a hero ability deals its tier number plus the characteristic', () => {
    const b = battle(['censor'], [['goblin_warrior', 3, 5]]);
    const h = need(b.units[0]);
    h.resource = 5;
    b.rng.force(6, 6); // 12 + 2 = tier 2
    run(b.use(h, need(h.abilities.find((a) => a.id === 'the_gods_punish_and_defend'))));
    // 8 + Might 2 holy damage, plus the kit's bonus for a melee weapon strike
    const kit = need(h.kits[0]);
    const bonus = (kit as unknown as { melee?: number[] }).melee?.[1] ?? 0;
    expect(foe(b).max - foe(b).stamina).toBeGreaterThanOrEqual(10 + bonus);
    expect(h.resource).toBe(2);
  });
  it('temporary Stamina goes first', () => {
    const b = battle(['fury'], [['goblin_warrior', 3, 5]]);
    const h = need(b.units[0]);
    h.temp = 4;
    run(b.hurt(h, 6));
    expect([h.temp, h.stamina]).toEqual([0, h.max - 2]);
  });
  it('weakness adds, immunity takes away, never below zero', () => {
    const b = battle(['fury'], [['goblin_warrior', 3, 5]]);
    const f = foe(b);
    f.weaknesses = { fire: 3 };
    f.immunities = { cold: 5 };
    run(b.hurt(f, 4, { type: 'fire' }));
    expect(f.max - f.stamina).toBe(7);
    run(b.hurt(f, 4, { type: 'cold' }));
    expect(f.max - f.stamina).toBe(7);
  });
  it('winded at half, dying at 0 or lower, dead at minus half', () => {
    const b = battle(['fury', 'tactician'], [['goblin_warrior', 10, 5]]);
    const h = need(b.units[0]);
    h.triggerUsed = true;
    const half = Math.floor(h.max / 2);
    run(b.hurt(h, h.max - half));
    expect(b.winded(h)).toBe(true);
    run(b.hurt(h, half));
    expect(b.dying(h)).toBe(true);
    expect(h.dead).toBe(false);
    expect(b.has(h, 'bleeding') !== undefined || b.dying(h)).toBe(true);
    run(b.hurt(h, half));
    expect(h.dead).toBe(true);
  });
  it('Catch Breath heals a third of maximum Stamina and uses a Recovery', () => {
    const b = battle(['fury'], [['goblin_warrior', 10, 5]]);
    const h = need(b.units[0]);
    expect(h.recoveryValue).toBe(Math.floor(h.max / 3));
    h.stamina = 1;
    const left = h.recoveries;
    run(b.recover(h));
    expect(h.stamina).toBe(1 + h.recoveryValue);
    expect(h.recoveries).toBe(left - 1);
  });
});

describe('forced movement', () => {
  it('stability shortens it', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5]]);
    const [h, f] = [need(b.units[0]), foe(b)];
    f.stability = 2;
    run(b.forceMove(h, f, 'push', 3, {}));
    expect(b.gap(h, f)).toBe(2);
  });
  it('slamming into a wall costs 2 damage plus 1 for each square left', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5]], ['################', ...Array.from({ length: 10 }, () => '#....###########'), '################']);
    const [h, f] = [need(b.units[0]), foe(b)];
    f.stability = 0;
    run(b.forceMove(h, f, 'push', 4, {}), (d) => (d.kind === 'cell' ? { cell: need(d.cells.find((c) => c.note && c.y === 5)) } : undefined));
    expect(f.pos).toEqual({ x: 4, y: 5 });
    expect(f.max - f.stamina).toBe(2 + 3);
  });
});

describe('edges and banes from position', () => {
  it('flanking gives an edge on melee strikes', () => {
    const b = battle(['tactician', 'fury'], [['goblin_warrior', 3, 5]]);
    const [a, c] = [need(b.units[0]), need(b.units[1])];
    const f = foe(b);
    c.pos = { x: 4, y: 5 };
    expect(b.swing(a, f, ability('melee_weapon_free_strike'), 'melee').edges).toContain('flanking');
    c.pos = { x: 3, y: 4 };
    expect(b.swing(a, f, ability('melee_weapon_free_strike'), 'melee').edges).not.toContain('flanking');
  });
  it('an enemy next to you gives a bane on ranged strikes', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5], ['goblin_warrior', 9, 5]]);
    const h = need(b.units[0]);
    expect(b.swing(h, foe(b, 1), null, 'ranged').banes).toContain('enemy adjacent');
  });
  it('prone: edge for melee against you, bane on your own strikes', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5]]);
    const [h, f] = [need(b.units[0]), foe(b)];
    b.put(f, { id: 'prone', ends: 'stays' });
    expect(b.swing(h, f, null, 'melee').net).toBe(1);
    expect(b.swing(f, h, null, 'melee').net).toBe(-1);
  });
  it('cover gives a bane and walls block', () => {
    const map = Array.from({ length: 12 }, () => '................');
    map[5] = '.....c..........';
    const b = battle(['tactician'], [['goblin_warrior', 8, 5]], map);
    expect(b.swing(need(b.units[0]), foe(b), null, 'ranged').banes).toContain('cover');
    map[4] = map[6] = '.....#..........';
    map[3] = map[7] = '.....#..........';
    map[5] = '.....#..........';
    const w = battle(['tactician'], [['goblin_warrior', 8, 5]], map);
    expect(w.sight(need(w.units[0]), foe(w))).toBe(0);
  });
});

describe('moving', () => {
  it('speed limits the walk, rough ground costs double', () => {
    const map = Array.from({ length: 12 }, () => '...,,...........');
    const b = battle(['tactician'], [['goblin_warrior', 15, 0]], map);
    const h = need(b.units[0]);
    const m = b.moves(h, 5);
    expect(m.find((x) => x.x === 4 && x.y === 5)?.cost).toBe(4);
    expect(m.find((x) => x.x === 5 && x.y === 5)?.cost).toBe(5);
    expect(m.some((x) => x.x === 6)).toBe(false);
  });
  it('leaving an enemy’s reach is flagged, shifting away is not', () => {
    const b = battle(['tactician'], [['goblin_warrior', 3, 5]]);
    const h = need(b.units[0]);
    expect(b.moves(h, 5).find((x) => x.x === 0 && x.y === 5)?.warn).toMatch(/strike/);
    const before = h.stamina;
    run(b.shift(h, 1, ''), (d) => (d.kind === 'cell' ? { cell: { x: 1, y: 5 } } : undefined));
    expect(h.pos).toEqual({ x: 1, y: 5 });
    expect(h.stamina).toBe(before);
  });
  it('slowed drops speed to 2', () => {
    const b = battle(['tactician'], [['goblin_warrior', 9, 5]]);
    const h = need(b.units[0]);
    b.put(h, { id: 'slowed', ends: 'eot' });
    expect(b.speed(h)).toBe(2);
  });
});

describe('minions share one pool of Stamina', () => {
  it('damage to one spills over to its squad', () => {
    const enc = { ...(yard as unknown as Encounter), groups: [{ id: 'g', members: [{ squad: 'goblin_spinecleaver', label: 'Reds', at: [[14, 5], [15, 7], [14, 9], [15, 3]] as Array<[number, number]> }] }] };
    const b = new DrawSteelBattle({ encounter: enc, heroes: ['fury'] }, new Rng(1));
    const s = need([...b.squads.values()][0]);
    expect(s.pool).toBe(20);
    run(b.hurt(foe(b), 11), () => undefined);
    expect(s.pool).toBe(9);
    expect(b.living('foes').length).toBe(2); // 11 damage fells two minions with 5 Stamina each
  });
});

describe('the data', () => {
  it('reads tier lines the way the book writes them', () => {
    expect(parseTier('5 + M holy damage')).toEqual([{ k: 'damage', n: 5, chars: ['M'], types: ['holy'] }]);
    expect(parseTier('8 damage; push 1')).toEqual([{ k: 'damage', n: 8 }, { k: 'move', how: 'push', n: 1 }]);
  });
  it('no hero or goblin ability has tier wording the game would silently skip', () => {
    const used = new Set<string>(['grab', 'knockback', 'escape_grab', ...[...HEROES.values()].flatMap((h) => h.abilities)]);
    const missing: string[] = [];
    const look = (id: string, tiers: ReadonlyArray<ReadonlyArray<{ k: string; text?: string }>> | undefined): void => {
      const s = SCRIPTS[id];
      for (const p of tiers?.flat() ?? []) if (p.k === 'text' && !s?.tierEffect && !s?.custom && !s?.after) missing.push(`${id}: ${p.text}`);
    };
    for (const id of used) look(id, ABILITIES.get(id)?.roll?.tiers as never);
    for (const m of MONSTERS.values()) for (const a of m.abilities) look(a.id, a.roll?.tiers as never);
    expect(missing).toEqual([]);
  });
  it('the practice fight is a standard fight by the book for 4, 5 and 6 heroes, and hard adds two heroes’ worth', () => {
    // Monsters: a level 1 hero is worth 4 + 2 x level = 6. Minion EV is for a group of four.
    const worth = (n: number): number =>
      (yard.groups as FoeGroup[]).filter((g) => (g.minParty ?? 0) <= n).flatMap((g) => g.members).reduce((s, m) => {
        const ev = (id: string): number => need(MONSTERS.get(id)).ev;
        return s + ('monster' in m ? ev(m.monster) : (ev(m.squad) * m.at.length) / 4 + (m.captain ? ev(m.captain.monster) : 0));
      }, 0);
    expect([4, 5, 6, 7, 8].map(worth)).toEqual([24, 30, 36, 42, 48]);
  });
});
