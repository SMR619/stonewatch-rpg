import { describe, expect, it } from 'vitest';
import type { Answer, Side } from '../../src/core/decisions';
import { Grid, gap, parseMap, reachable } from '../../src/core/grid';
import { Rng } from '../../src/core/rng';
import { BattleRunner } from '../../src/core/runner';
import { drawSteel } from '../../src/rules/drawsteel';
import type { DrawSteelSetup, Encounter } from '../../src/rules/drawsteel/sim';
import yard from '../../packs/practice-yard/yard-drawsteel.json';

const LEGEND = { '#': 'wall', c: 'low', ',': 'difficult', '.': 'floor' } as const;
const grid = (...rows: string[]): Grid => new Grid(parseMap(rows, LEGEND));
const setup = (heroes: string[], threat = 0): DrawSteelSetup => ({ encounter: yard as unknown as Encounter, heroes, threat });
const PARTY = ['tactician', 'fury', 'conduit', 'shadow', 'elementalist', 'censor'];
const BOTH: ReadonlySet<Side> = new Set<Side>(['heroes', 'foes']);

describe('dice', () => {
  it('repeats exactly from the same seed and stays in range', () => {
    const a = new Rng(42).dice(500, 10);
    expect(new Rng(42).dice(500, 10)).toEqual(a);
    expect(Math.min(...a)).toBe(1);
    expect(Math.max(...a)).toBe(10);
  });
});

describe('grid', () => {
  it('counts diagonals as one square', () => {
    expect(gap({ x: 0, y: 0 }, 1, { x: 3, y: 2 }, 1)).toBe(3);
    expect(gap({ x: 0, y: 0 }, 2, { x: 2, y: 1 }, 1)).toBe(1);
  });
  it('blocks sight through walls and gives cover behind low objects', () => {
    const g = grid('..#..', '..#..', '..#..', '.....', '..c..', '.....');
    expect(g.sight({ x: 0, y: 1 }, 1, { x: 4, y: 1 }, 1)).toBe(0);
    expect(g.sight({ x: 0, y: 4 }, 1, { x: 4, y: 4 }, 1)).toBe(1);
    expect(g.sight({ x: 0, y: 3 }, 1, { x: 4, y: 3 }, 1)).toBe(2);
  });
  it('does not cut wall corners and finds the cheap way round', () => {
    const g = grid('...', '.#.', '...');
    expect(g.cutsCorner({ x: 0, y: 1 }, { x: 1, y: 0 })).toBe(true);
    const r = reachable({ x: 0, y: 1 }, 6, (a, b) => (!g.fits(b, 1) || g.cutsCorner(a, b) ? Infinity : 1));
    expect(r.get(1 * 1024 + 2)?.cost).toBe(4);
  });
});

describe('saving, replay and undo', () => {
  it('rebuilds the same fight from its seed and answers', () => {
    const a = new BattleRunner(drawSteel, setup(PARTY.slice(0, 5)), 77, BOTH);
    a.runAuto();
    const s = a.save();
    const b = new BattleRunner(drawSteel, setup(PARTY.slice(0, 5)), s.seed, BOTH, JSON.parse(JSON.stringify(s.answers)) as Answer[]);
    expect(b.result).toEqual(a.result);
    expect(b.view()).toEqual(a.view());
    expect(b.dice.draws).toBe(a.dice.draws);
  });

  it('takes back a walk, but never a roll', () => {
    const r = new BattleRunner(drawSteel, setup(PARTY.slice(0, 4)), 5);
    r.runAuto();
    for (let i = 0; i < 20 && r.decision?.kind !== 'turn'; i++) {
      if (r.decision?.kind === 'pickActor') r.answer({ id: 'tactician' });
      else r.autoStep();
      r.runAuto();
    }
    const d = r.decision;
    if (d?.kind !== 'turn') throw new Error('expected a hero turn');
    const before = r.view();
    const m = d.moves.find((x) => !x.warn);
    if (!m) throw new Error('nowhere to walk');
    r.answer({ move: { x: m.x, y: m.y } });
    expect(r.view()).not.toEqual(before);
    expect(r.canUndo).toBe(true);
    r.undo();
    expect(r.view()).toEqual(before);
    // Shoot something: once dice are out, there is no way back.
    r.answer({ action: 'patient_shot' });
    const t = r.decision;
    if (t?.kind !== 'targets') throw new Error('expected targets');
    expect(r.canUndo).toBe(true);
    r.answer({ targets: [t.options[0]?.id ?? ''] });
    expect(r.canUndo).toBe(false);
  });

  it('gives the same hint twice and changes nothing by asking', () => {
    const r = new BattleRunner(drawSteel, setup(PARTY.slice(0, 4)), 9);
    r.runAuto();
    const v = r.view();
    expect(r.hint()).toEqual(r.hint());
    expect(r.view()).toEqual(v);
  });
});

it('what you can see never depends on what was asked before', () => {
  const rows = yard.map;
  const make = (): Grid => new Grid(parseMap(rows, yard.legend as Record<string, 'floor'>));
  const warm = make();
  const spots = [[4, 4], [12, 5], [16, 5], [18, 8], [2, 7], [9, 5], [10, 2]].map(([x, y]) => ({ x: x as number, y: y as number }));
  for (const a of spots) for (const b of spots) warm.sight(b, 1, a, 1);
  for (const a of spots) for (const b of spots) expect(warm.sight(a, 1, b, 1)).toBe(make().sight(a, 1, b, 1));
});

describe('whole fights, played by the tactics on both sides', () => {
  for (const [n, threat] of [[4, 0], [5, 0], [6, 0], [4, 2], [6, 2]] as const)
    it(`${n} heroes, ${threat ? 'hard' : 'standard'}: always finishes and the heroes can win`, { timeout: 60000 }, () => {
      let wins = 0;
      for (let seed = 1; seed <= 6; seed++) {
        const r = new BattleRunner(drawSteel, setup(PARTY.slice(0, n), threat), seed, BOTH);
        r.runAuto(6000);
        expect(r.result, `seed ${seed} never ended`).not.toBeNull();
        if (r.result?.winner === 'heroes') wins++;
        for (const u of r.view().units) {
          expect(u.hp).toBeLessThanOrEqual(u.maxHp);
          expect(Number.isInteger(u.hp)).toBe(true);
          expect(u.temp).toBeGreaterThanOrEqual(0);
        }
      }
      expect(wins).toBeGreaterThan(2);
    });
});
