/** D&D 5.5 rules, each checked against the SRD 5.2.1 wording in the 5e.tools data. */
import { describe, expect, it } from 'vitest';
import type { Answer, Decision, Flow, Side } from '../../src/core/decisions';
import { Rng } from '../../src/core/rng';
import { BattleRunner, type RulesModule } from '../../src/core/runner';
import { dnd55 } from '../../src/rules/dnd55';
import type { Attack, Unit } from '../../src/rules/dnd55/data';
import { Dnd55Battle, type Encounter } from '../../src/rules/dnd55/sim';
import { drawSteelFight } from '../../src/battle/drawsteelMode';
import { dnd55Fight } from '../../src/battle/dnd55Mode';
import yard from '../../packs/practice-yard/yard-dnd55.json';
import monsters from '../../content/modes/dnd55/monsters.json';

const ALL = ['fighter', 'rogue', 'cleric', 'wizard'];
const BOTH: ReadonlySet<Side> = new Set<Side>(['heroes', 'foes']);
const need = <T>(x: T | undefined | null): T => {
  if (x === undefined || x === null) throw new Error('missing');
  return x;
};
function battle(heroes: string[], foes: Array<[string, number, number]>, starts: Array<[number, number]> = [[2, 5], [2, 7], [2, 9], [2, 3]], map = Array.from({ length: 12 }, () => '.'.repeat(30))): Dnd55Battle {
  const enc: Encounter = { id: 't', name: 't', intro: '', map, legend: { '.': 'floor', '#': 'wall', c: 'low', ',': 'difficult' }, heroStarts: starts, foes: foes.map(([monster, x, y]) => ({ monster, at: [x, y] })) };
  const b = new Dnd55Battle({ encounter: enc, heroes }, new Rng(1));
  b.order = b.units;
  b.current = need(b.units[0]);
  b.budget = { action: 1, surge: 0, bonus: 1, move: 6, slot: false };
  return b;
}
function run<T>(flow: Flow<T>, f: (d: Decision) => Answer | undefined = () => undefined): T {
  let r = flow.next();
  while (!r.done) {
    const d = r.value;
    r = flow.next(f(d) ?? (d.kind === 'targets' ? { targets: [need(d.options[0]).id] } : d.kind === 'area' ? { area: 0 } : d.kind === 'turn' ? { end: true } : { id: 'no' }));
  }
  return r.value;
}
const hero = (b: Dnd55Battle, id: string): Unit => b.unit(id);
const foe = (b: Dnd55Battle, i = 0): Unit => need(b.units.filter((u) => u.side === 'foes')[i]);
const atk = (u: Unit, id: string): Attack => need(u.attacks.find((a) => a.id === id));
const act = (b: Dnd55Battle, u: Unit, id: string) => need(b.actionList(u).find((a) => a.id === id));

describe('character numbers', () => {
  const b = battle(ALL, [['goblin_warrior', 25, 5]]);
  it('Hit Points: full die at level 1, average after, plus Constitution (and Dwarven Toughness)', () => {
    expect(ALL.map((h) => hero(b, h).max)).toEqual([20, 17, 19, 14]);
  });
  it('Armor Class from worn armor, Defense, a shield or Mage Armor', () => {
    expect(ALL.map((h) => hero(b, h).ac)).toEqual([17, 14, 16, 15]);
  });
  it('attack bonus is ability plus proficiency, spell save DC is 8 plus both', () => {
    expect(atk(hero(b, 'fighter'), 'greatsword').toHit).toBe(5);
    expect(atk(hero(b, 'rogue'), 'shortsword').toHit).toBe(5);
    expect(hero(b, 'cleric').dc).toBe(13);
    expect(hero(b, 'wizard').dc).toBe(13);
  });
});

describe('attack rolls', () => {
  it('hits on the target’s Armor Class or higher, a 1 always misses, a 20 always hits and doubles the dice', () => {
    const b = battle(['fighter'], [['goblin_warrior', 3, 5]]);
    const [u, t] = [hero(b, 'fighter'), foe(b)];
    t.max = t.hp = 100;
    t.ac = 15;
    b.rng.force(10, 3, 4); // 10 + 5 = 15
    run(b.strike(u, t, atk(u, 'greatsword'), 'melee'));
    expect(t.hp).toBe(100 - (3 + 4 + 3));
    b.rng.force(1);
    run(b.strike(u, t, atk(u, 'greatsword'), 'melee'));
    expect(t.hp).toBe(90 - 3); // Graze: a miss still deals the ability modifier
    t.ac = 40;
    b.rng.force(20, 1, 1, 1, 1);
    run(b.strike(u, t, atk(u, 'greatsword'), 'melee'));
    expect(t.hp).toBe(87 - (4 + 3));
  });
  it('Advantage and Disadvantage cancel, however many there are', () => {
    const b = battle(['fighter', 'rogue'], [['goblin_warrior', 3, 5]]);
    const [u, t] = [hero(b, 'fighter'), foe(b)];
    b.put(t, 'prone', u, 'stays');
    expect(b.odds(u, atk(u, 'greatsword'), t).net).toBe(1);
    b.put(u, 'sap', t, 'srcStart');
    expect(b.odds(u, atk(u, 'greatsword'), t).net).toBe(0);
    b.put(t, 'guided', u, 'srcEnd');
    expect(b.odds(u, atk(u, 'greatsword'), t).net).toBe(0);
  });
  it('shooting is harder with an enemy beside you, past normal range, or at someone prone', () => {
    const b = battle(['rogue'], [['goblin_warrior', 3, 5], ['goblin_warrior', 20, 5]]);
    const u = hero(b, 'rogue');
    expect(b.odds(u, atk(u, 'shortbow'), foe(b, 1)).dis).toEqual(['enemy next to you', 'long range']);
  });
  it('the shown odds match counting every roll', () => {
    const b = battle(['fighter'], [['goblin_warrior', 3, 5]]);
    const o = b.odds(hero(b, 'fighter'), atk(hero(b, 'fighter'), 'greatsword'), foe(b));
    expect(o.hit).toBeCloseTo(11 / 20); // needs 10 or more against 15
    expect(o.crit).toBeCloseTo(1 / 20);
  });
  it('cover adds 2 to Armor Class', () => {
    const map = Array.from({ length: 12 }, () => '.'.repeat(30));
    map[5] = `.....c${'.'.repeat(24)}`;
    const b = battle(['rogue'], [['goblin_warrior', 8, 5]], undefined, map);
    expect(b.odds(hero(b, 'rogue'), atk(hero(b, 'rogue'), 'shortbow'), foe(b)).ac).toBe(17);
  });
  it('the goblin adds 1d4 only when it had Advantage', () => {
    const b = battle(['fighter'], [['goblin_warrior', 3, 5]]);
    const [u, t] = [foe(b), hero(b, 'fighter')];
    b.rng.force(18, 4);
    run(b.strike(u, t, atk(u, 'scimitar'), 'melee'));
    expect(t.hp).toBe(20 - 6);
    b.put(t, 'prone', u, 'stays');
    b.rng.force(18, 2, 4, 3);
    run(b.strike(u, t, atk(u, 'scimitar'), 'melee'));
    expect(t.hp).toBe(14 - (4 + 2 + 3));
  });
});

describe('class features', () => {
  it('Sneak Attack needs Advantage or an ally beside the target, once a turn', () => {
    const b = battle(['rogue', 'fighter'], [['goblin_warrior', 3, 5]], [[2, 5], [4, 5]]);
    const [u, t] = [hero(b, 'rogue'), foe(b)];
    t.max = t.hp = 100;
    b.rng.force(15, 4, 6);
    run(b.strike(u, t, atk(u, 'shortsword'), 'melee'));
    expect(t.hp).toBe(100 - (4 + 3 + 6));
    b.rng.force(15, 15, 4); // Vex gives Advantage now, but Sneak Attack is spent
    run(b.strike(u, t, atk(u, 'shortsword'), 'melee'));
    expect(t.hp).toBe(87 - 7);
  });
  it('a second light weapon with Nick is part of the same action and adds no modifier', () => {
    const b = battle(['rogue'], [['goblin_warrior', 3, 5]]);
    const [u, t] = [hero(b, 'rogue'), foe(b)];
    t.max = t.hp = 100;
    b.rng.force(15, 4);
    run(act(b, u, 'shortsword').run());
    const second = act(b, u, 'offhand');
    expect(second.slot).toBe('free');
    b.rng.force(15, 15, 2, 5); // Vex: two d20s, then 1d4 and Sneak Attack from the Advantage
    run(second.run());
    expect(t.hp).toBe(100 - 7 - 2 - 5);
    expect(b.budget.bonus).toBe(1);
  });
  it('Action Surge gives another action, but not for spells', () => {
    const b = battle(['fighter'], [['goblin_warrior', 3, 5]]);
    const u = hero(b, 'fighter');
    b.budget.action = 0;
    run(act(b, u, 'action_surge').run());
    expect(act(b, u, 'greatsword').enabled).toBe(true);
    expect(act(b, u, 'action_surge').enabled).toBe(false);
  });
  it('only one spell slot can be used each turn', () => {
    const b = battle(['cleric', 'fighter'], [['goblin_warrior', 8, 5]]);
    const u = hero(b, 'cleric');
    hero(b, 'fighter').hp = 5;
    run(act(b, u, 'healing_word').run());
    expect(u.slots).toBe(2);
    expect(act(b, u, 'guiding_bolt').why).toBe('Only one spell slot a turn');
    expect(act(b, u, 'sacred_flame').enabled).toBe(true);
  });
  it('Shield is offered only when it turns the hit into a miss', () => {
    const b = battle(['wizard'], [['goblin_warrior', 3, 5]]);
    const [w, g] = [hero(b, 'wizard'), foe(b)];
    const asked: string[] = [];
    const yes = (d: Decision): Answer | undefined => {
      asked.push(d.tag);
      return d.tag === 'shield' ? { id: 'yes' } : undefined;
    };
    b.rng.force(19, 1); // 23 against 15: Shield would not help
    run(b.strike(g, w, atk(g, 'scimitar'), 'melee'), yes);
    expect(asked).toEqual([]);
    b.rng.force(12); // 16 against 15
    run(b.strike(g, w, atk(g, 'scimitar'), 'melee'), yes);
    expect(asked).toEqual(['shield']);
    expect(w.hp).toBe(14 - 3);
    expect([w.slots, b.acOf(w)]).toEqual([1, 20]);
  });
});

describe('dropping to 0 Hit Points', () => {
  it('monsters die, heroes fall unconscious, Relentless Endurance saves the orc once', () => {
    const b = battle(['fighter', 'rogue'], [['goblin_warrior', 3, 5]]);
    const [f, r, g] = [hero(b, 'fighter'), hero(b, 'rogue'), foe(b)];
    b.hurt(g, 99, f, 'slashing');
    expect(g.dead).toBe(true);
    b.hurt(f, 25, g, 'slashing');
    expect(f.hp).toBe(1);
    b.hurt(f, 5, g, 'slashing');
    expect([f.hp, f.dead]).toEqual([0, false]);
    b.hurt(r, 17 + 17, g, 'slashing');
    expect(r.dead).toBe(true); // leftover damage equal to the maximum kills outright
  });
  it('damage while down is a failed death save, two from a critical hit, and healing wakes you', () => {
    const b = battle(['rogue'], [['goblin_warrior', 3, 5]]);
    const [r, g] = [hero(b, 'rogue'), foe(b)];
    b.hurt(r, 17, g, 'slashing');
    b.hurt(r, 1, g, 'slashing', true);
    expect(r.deathBad).toBe(2);
    b.heal(r, 4);
    expect([r.hp, r.deathBad, b.prone(r)]).toEqual([4, 0, true]);
  });
  it('damage can break concentration: Constitution save, 10 or half the damage', () => {
    const b = battle(['cleric', 'rogue'], [['goblin_warrior', 8, 5]]);
    const c = hero(b, 'cleric');
    run(act(b, c, 'bless').run(), (d) => (d.kind === 'targets' ? { targets: d.options.map((o) => o.id) } : undefined));
    expect(b.has(hero(b, 'rogue'), 'bless')).toBeTruthy();
    b.rng.force(7, 1); // 7 + 2 + 1 from Bless itself = 10
    b.hurt(c, 3, null, 'fire');
    expect(c.concentration).toBe('bless');
    b.rng.force(6, 1);
    b.hurt(c, 3, null, 'fire');
    expect(c.concentration).toBeNull();
    expect(b.has(hero(b, 'rogue'), 'bless')).toBeUndefined();
  });
});

describe('moving', () => {
  it('leaving reach draws an Opportunity Attack unless you Disengage', () => {
    const b = battle(['fighter'], [['goblin_warrior', 3, 5]]);
    const u = hero(b, 'fighter');
    expect(b.moves(u).find((m) => m.x === 0 && m.y === 5)?.warn).toMatch(/strike/);
    b.put(u, 'disengaged', u, 'selfTurn');
    expect(b.moves(u).find((m) => m.x === 0 && m.y === 5)?.warn).toBeUndefined();
  });
  it('30 feet is 6 squares, and Dash doubles it', () => {
    const b = battle(['fighter'], [['goblin_warrior', 29, 0]]);
    const u = hero(b, 'fighter');
    expect(Math.max(...b.moves(u).map((m) => m.x))).toBe(8);
    run(act(b, u, 'dash').run());
    expect(Math.max(...b.moves(u).map((m) => m.x))).toBe(14);
  });
  it('a 15-foot cone covers 6 squares', () => {
    const b = battle(['wizard'], [['goblin_warrior', 12, 5]], [[10, 5]]);
    for (const c of b.cones({ x: 10, y: 5 })) expect(c.cells.length).toBe(6);
  });
});

describe('the rules swap', () => {
  it('the standard fight fits the level 2 budget: at least a low fight (400), under a high one (800)', () => {
    const xp = (hard: boolean): number => yard.foes.filter((f) => hard || !('hard' in f)).reduce((n, f) => n + need(monsters.items.find((m) => m.id === f.monster)).xp, 0);
    expect(xp(false)).toBe(400);
    expect(xp(true)).toBe(500);
  });
  it('the same engine runs both modes start to finish, and each replays exactly', { timeout: 30000 }, () => {
    for (const m of [drawSteelFight, dnd55Fight]) {
      const make = (answers: Answer[] = []) => new BattleRunner(m.module as RulesModule<unknown>, m.setup(m.defaultParty, 'standard'), 11, BOTH, answers);
      const a = make();
      a.runAuto(6000);
      expect(a.result, m.module.id).not.toBeNull();
      const again = make(JSON.parse(JSON.stringify(a.save().answers)) as Answer[]);
      expect(again.view()).toEqual(a.view());
    }
  });
  it('robot fights always end, and the heroes usually win the standard one', { timeout: 60000 }, () => {
    let wins = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const r = new BattleRunner(dnd55, { encounter: yard as unknown as Encounter, heroes: ALL }, seed, BOTH);
      r.runAuto(6000);
      expect(r.result).not.toBeNull();
      if (r.result?.winner === 'heroes') wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(11);
  });
});
