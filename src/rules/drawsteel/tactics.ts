/**
 * Fixed tactics. Given the same position this always makes the same choice: no dice, no AI service.
 * Every option gets a score built from expected damage, how well conditions would stick, how exposed
 * the creature would be, and what its role is supposed to do. The highest score wins; ties go to the
 * first option in a fixed order.
 *
 * The same scoring can play the heroes, which is how the test robot fights thousands of battles and
 * how the "decide for me" button works.
 */
import type { Answer, Decision } from '../../core/decisions';
import { gap, key, type Pt } from '../../core/grid';
import type { DrawSteelBattle, Mode } from './sim';
import type { Ability } from './types';
import type { Unit } from './unit';

interface Plan {
  actor: string;
  action: string;
  targets: string[];
  area?: string;
  at: Pt;
  score: number;
}

const COND_VALUE: Record<string, number> = { bleeding: 3.5, dazed: 5, frightened: 3, grabbed: 3, prone: 2.5, restrained: 5, slowed: 2.5, taunted: 2, weakened: 3.5 };

export class Tactics {
  private plan: Plan | null = null;

  constructor(private readonly b: DrawSteelBattle) {}

  decide(d: Decision): Answer {
    switch (d.kind) {
      case 'pickActor':
        return { id: d.side === 'heroes' ? this.nextHero(d.options) : this.nextGroup(d.options) };
      case 'turn':
        return this.turn(d);
      case 'targets':
        return this.targets(d);
      case 'cell':
        return this.cell(d);
      case 'area':
        return this.area(d);
      case 'choose':
        return { id: this.choose(d) };
      case 'boost':
        return this.boost(d);
    }
  }

  // ---------------------------------------------------------------- who goes

  private nextHero(ids: string[]): string {
    // Hurt heroes and healers first if somebody is dying; otherwise whoever can hit the most right now.
    const b = this.b;
    const dying = b.living('heroes').some((h) => b.dying(h));
    let best = ids[0] as string;
    let bs = -Infinity;
    for (const id of ids) {
      const u = b.unit(id);
      let s = u.resource;
      if (dying && u.abilities.some((a) => a.id === 'healing_grace')) s += 50;
      if (u.hero?.classId === 'tactician') s += 3;
      s += b.enemies(u).some((e) => b.gap(u, e) <= 6) ? 4 : 0;
      if (s > bs) {
        bs = s;
        best = id;
      }
    }
    return best;
  }

  private nextGroup(ids: string[]): string {
    // The group nearest the heroes goes first, before the heroes can thin it out.
    const b = this.b;
    let best = ids[0] as string;
    let bs = Infinity;
    for (const id of ids) {
      const g = b.groups.find((x) => x.id === id);
      const crew = b.living('foes').filter((u) => u.group === g?.id);
      const d = Math.min(...crew.map((u) => Math.min(...b.living('heroes').map((h) => b.gap(u, h)))));
      if (d < bs) {
        bs = d;
        best = id;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- scoring

  /** How much u wants to hurt t. */
  private focus(u: Unit, t: Unit): number {
    const b = this.b;
    let f = 1;
    if (t.side === 'heroes') {
      if (b.dying(t)) f *= 0.35; // still dangerous, but the standing ones matter more
      const role = u.monster?.role ?? '';
      const soft = t.max <= 24;
      if (role === 'Harrier' || role === 'Ambusher') f *= soft ? 1.35 : 0.95;
      if (role === 'Hexer' || role === 'Controller') f *= soft ? 1 : 1.15;
      if (b.winded(t) && !b.dying(t)) f *= 1.15;
    } else {
      if (t.monster?.role === 'Support' || t.monster?.role === 'Hexer') f *= 1.25;
      if (u.marked === t.id || b.living('heroes').some((h) => h.marked === t.id)) f *= 1.2;
      if (t.squad) f *= 0.95;
    }
    return f;
  }

  /** Expected value of ab on t, used from `at`. */
  private worth(u: Unit, ab: Ability, t: Unit, at: Pt, mode: Mode): number {
    const b = this.b;
    if (!ab.roll) return 0;
    const s = b.swing(u, t, ab, mode, at);
    const ch = b.tierChances(b.rollBonus(u, ab), s.net);
    let v = 0;
    const left = t.squad ? (b.squads.get(t.squad)?.pool ?? 0) : t.stamina + t.temp;
    for (const tier of [1, 2, 3] as const) {
      let dmg = 0;
      let x = 0;
      for (const p of ab.roll.tiers[tier - 1] ?? []) {
        const sticks = !('pot' in p) || !p.pot || b.resists(t, p.pot.char) < b.potencyNumber(u, p.pot);
        if (!sticks) continue;
        if (p.k === 'damage') dmg += b.partDamage(u, ab, p, tier, mode, 'fire') + (p.dice ? (p.dice[0] * (p.dice[1] + 1)) / 2 : 0);
        else if (p.k === 'cond') x += p.ids.reduce((q, id) => q + (b.has(t, id) ? 0 : (COND_VALUE[id] ?? 1)), 0) * (t.squad ? 0.3 : 1);
        else if (p.k === 'move') x += Math.min(2.5, p.n * 0.4);
        else if (p.k === 'weakness') x += 3;
        else if (p.k === 'text') x += 2;
      }
      const useful = t.side === 'heroes' ? dmg : t.squad ? Math.min(dmg, left) : Math.min(dmg, left + 1);
      const kill = t.side === 'heroes' ? dmg >= left && left > 0 : !t.squad && dmg >= left;
      v += (ch[tier - 1] ?? 0) * (useful + x + (kill ? 5 : 0));
    }
    return v * this.focus(u, t);
  }

  /** How good a square is to end up on, apart from what can be hit from it. */
  private standing(u: Unit, at: Pt): number {
    const b = this.b;
    const foes = b.enemies(u);
    const role = u.monster?.role ?? '';
    const shooter = role === 'Artillery' || role === 'Hexer' || role === 'Controller' || (u.side === 'heroes' && !u.abilities.some((a) => a.signature && a.distance.melee && !a.distance.ranged) && u.max < 30);
    let v = 0;
    const near = Math.min(...foes.map((e) => gap(at, u.n, e.pos, e.n)));
    const touching = foes.filter((e) => gap(at, u.n, e.pos, e.n) <= 1).length;
    if (shooter) {
      v += Math.min(near, 7) * 0.35 - touching * 2;
      if (foes.every((e) => b.grid.sight(at, u.n, e.pos, e.n) < 2)) v += 1;
    } else {
      v -= near * 0.25;
      v -= Math.max(0, touching - 1) * (u.side === 'heroes' ? 0.8 : 0.2);
    }
    if (u.side === 'foes' && !shooter) {
      // Don't bunch up for the fire mage.
      v -= b.allies(u).filter((a) => gap(at, u.n, a.pos, a.n) <= 1).length * 0.15;
    }
    for (const z of b.zones) if (z.hurts === u.side && z.cells.has(key(at.x, at.y))) v -= 3;
    if (b.grid.at(at.x, at.y) === 'hazard') v -= 5;
    return v;
  }

  private spots(u: Unit, d: Extract<Decision, { kind: 'turn' }>): Array<{ at: Pt; tax: number }> {
    const list = [{ at: u.pos, tax: 0 }];
    for (const m of d.moves) {
      let tax = m.cost * 0.02;
      if (m.warn?.includes('strike you')) tax += u.side === 'heroes' ? 4 : 2;
      if (m.warn?.includes('hurts for')) tax += 4;
      list.push({ at: { x: m.x, y: m.y }, tax });
    }
    return list;
  }

  // ---------------------------------------------------------------- a turn

  private turn(d: Extract<Decision, { kind: 'turn' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    const can = new Map(d.actions.filter((a) => a.enabled).map((a) => [a.id, a]));
    const open = (slot: string): boolean => d.budget.some((x) => x.label === slot && x.left);
    // Carry on with a plan that has got to its square.
    const p = this.plan;
    if (p && p.actor === u.id && p.at.x === u.pos.x && p.at.y === u.pos.y && can.has(p.action)) {
      return { action: p.action };
    }
    this.plan = null;

    if (can.has('stand_up') && (open('Maneuver') || !b.enemies(u).some((e) => b.gap(u, e) <= 1))) return { action: 'stand_up' };
    if (can.has('escape_grab') && open('Maneuver')) return { action: 'escape_grab' };

    // Heroes look after each other before anything else.
    if (u.side === 'heroes') {
      const care = this.care(u, can, open);
      if (care) return care;
    }

    // Best attack over every square we could stand on.
    const spots = this.spots(u, d);
    const options: Plan[] = [];
    const abilities = u.abilities.filter((a) => {
      const v = d.actions.find((x) => x.id === a.id);
      if (!v || !a.roll) return false;
      if (a.action === 'main' && !open('Main')) return false;
      if (a.action === 'maneuver' && !open('Maneuver')) return false;
      const res = u.side === 'heroes' ? u.resource : b.malice;
      return (a.cost ?? 0) <= res && !v.why?.startsWith('Already');
    });
    for (const { at, tax } of spots) {
      const base = this.standing(u, at) - tax;
      for (const ab of abilities) {
        const thrift = (ab.cost ?? 0) * (u.side === 'heroes' ? 0.9 : 0.8);
        if (ab.distance.burst || ab.distance.cube || ab.distance.line) {
          let best: { v: number; key: string; hits: string[] } | null = null;
          for (const a of b.areas(u, ab, at)) {
            if (!a.hits.length) continue;
            const v = a.hits.reduce((s, t) => s + this.worth(u, ab, t, at, 'area'), 0);
            if (!best || v > best.v) best = { v, key: `${a.at.x},${a.at.y}`, hits: a.hits.map((h) => h.id) };
          }
          if (best) options.push({ actor: u.id, action: ab.id, targets: best.hits, area: best.key, at, score: best.v - thrift + base });
          continue;
        }
        const max = typeof ab.target.count === 'number' ? ab.target.count : 1;
        const list = b
          .legalTargets(u, ab, at)
          .map((t) => ({ t, v: this.worth(u, ab, t, at, b.modeFor(u, ab, t, at) ?? 'melee') }))
          .sort((x, y) => y.v - x.v)
          .slice(0, max);
        if (list.length) options.push({ actor: u.id, action: ab.id, targets: list.map((x) => x.t.id), at, score: list.reduce((s, x) => s + x.v, 0) - thrift + base });
      }
    }
    // Set-up moves cost a maneuver, not the attack.
    if (open('Maneuver')) {
      if (u.side === 'heroes') {
        const setup = this.setup(u, can);
        if (setup) return setup;
      }
      if (can.has('swamp_gas') && !b.zones.some((z) => z.owner === u.id)) return { action: 'swamp_gas' };
      if (can.has('get_reckless') && b.allies(u).filter((a) => b.gap(u, a) <= 5 && b.enemies(a).some((h) => b.gap(a, h) <= 7)).length >= 2) return { action: 'get_reckless' };
    }
    options.sort((x, y) => y.score - x.score || x.action.localeCompare(y.action) || x.at.y - y.at.y || x.at.x - y.at.x);
    const best = options[0];
    if (best && best.score - this.standing(u, best.at) > 0) {
      this.plan = best;
      if (best.at.x === u.pos.x && best.at.y === u.pos.y) {
        if (can.has(best.action)) return { action: best.action };
      } else return { move: best.at };
    }
    const mainOpen = open('Main');
    const canStrikeNow = d.actions.some((a) => a.enabled && a.slot === 'main' && a.canHit?.length && a.id !== 'charge');
    if (mainOpen && !canStrikeNow) {
      if (can.has('charge')) return { action: 'charge' };
      const go = this.approach(u, d);
      if (go) return go;
      if (can.has('extra_move') && !best) return { action: 'extra_move' };
    }
    if (mainOpen && can.has('free_strike')) return { action: 'free_strike' };
    if (open('Maneuver') && u.side === 'heroes') {
      if (can.has('catch_breath') && u.stamina <= u.max - u.recoveryValue) return { action: 'catch_breath' };
      if (can.has('knockback')) return { action: 'knockback' };
      if (can.has('aid_attack')) return { action: 'aid_attack' };
    }
    // Shooters back off with whatever movement is left.
    if (!mainOpen && d.moves.length) {
      const here = this.standing(u, u.pos);
      let bestCell: Pt | null = null;
      let bv = here + 0.6;
      for (const s of spots) {
        const v = this.standing(u, s.at) - s.tax;
        if (v > bv) {
          bv = v;
          bestCell = s.at;
        }
      }
      if (bestCell) return { move: bestCell };
    }
    return { end: true };
  }

  /** Healing, when somebody needs it. */
  private care(u: Unit, can: Map<string, unknown>, open: (s: string) => boolean): Answer | null {
    const b = this.b;
    const heroes = b.living('heroes');
    const needs = (h: Unit): boolean => h.recoveries > 0 && (b.dying(h) || h.stamina <= h.max - h.recoveryValue - 2);
    if (can.has('healing_grace') && open('Maneuver') && heroes.some((h) => needs(h) && b.gap(u, h) <= 12 && (b.dying(h) || b.winded(h)))) return { action: 'healing_grace' };
    if (can.has('heal') && open('Main') && heroes.some((h) => h !== u && b.dying(h) && h.recoveries > 0 && b.gap(u, h) <= 1)) return { action: 'heal' };
    if (can.has('catch_breath') && open('Maneuver') && b.winded(u)) return { action: 'catch_breath' };
    if (can.has('token_heal') && b.dying(u)) return { action: 'token_heal' };
    return null;
  }

  private setup(u: Unit, can: Map<string, unknown>): Answer | null {
    const b = this.b;
    if (can.has('mark') && (!u.marked || b.unit(u.marked).dead)) return { action: 'mark' };
    if (can.has('judgment') && (!u.judged || b.unit(u.judged).dead)) return { action: 'judgment' };
    if (can.has('black_ash_teleport') && !u.hidden && !b.enemies(u).some((e) => b.gap(u, e) <= 1) && u.surges < 3) {
      for (let y = u.pos.y - 5; y <= u.pos.y + 5; y++)
        for (let x = u.pos.x - 5; x <= u.pos.x + 5; x++) {
          const p = { x, y };
          if (b.canStand(u, p) && b.grid.sight(u.pos, u.n, p, u.n) > 0 && b.enemies(u).every((e) => b.grid.sight(e.pos, e.n, p, u.n) < 2) && b.enemies(u).some((e) => gap(p, 1, e.pos, e.n) <= 9)) return { action: 'black_ash_teleport' };
        }
    }
    if (can.has('practical_magic') && b.enemies(u).some((t) => !t.hidden && b.gap(u, t) <= 10 && b.sight(u, t) > 0)) return { action: 'practical_magic' };
    return null;
  }

  /** Nobody in reach: close in. */
  private approach(u: Unit, d: Extract<Decision, { kind: 'turn' }>): Answer | null {
    const b = this.b;
    if (!d.moves.length) return null;
    const dist = this.pathDistances(u);
    let best: Pt | null = null;
    let bd = dist.get(key(u.pos.x, u.pos.y)) ?? Infinity;
    for (const m of d.moves) {
      if (m.warn) continue;
      const v = dist.get(key(m.x, m.y)) ?? Infinity;
      if (v < bd) {
        bd = v;
        best = { x: m.x, y: m.y };
      }
    }
    void b;
    return best ? { move: best } : null;
  }

  /** Walking distance from every square to the nearest enemy of u, around walls. */
  private pathDistances(u: Unit): Map<number, number> {
    const b = this.b;
    const out = new Map<number, number>();
    let front: Pt[] = [];
    for (const e of b.enemies(u))
      for (const p of b.grid.ring(e.pos, e.n)) {
        if (!out.has(key(p.x, p.y))) {
          out.set(key(p.x, p.y), 0);
          front.push(p);
        }
      }
    for (let n = 1; front.length && n < 80; n++) {
      const next: Pt[] = [];
      for (const p of front)
        for (const q of b.grid.ring(p, 1)) {
          if (b.grid.cutsCorner(p, q) || out.has(key(q.x, q.y))) continue;
          out.set(key(q.x, q.y), n);
          next.push(q);
        }
      front = next;
    }
    return out;
  }

  // ---------------------------------------------------------------- smaller questions

  private targets(d: Extract<Decision, { kind: 'targets' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    const ids = d.options.map((o) => o.id);
    const friendly = ids.length > 0 && ids.every((id) => b.unit(id).side === u.side);
    if (this.plan && this.plan.action === d.tag && this.plan.actor === d.actor) {
      const t = this.plan.targets.filter((id) => ids.includes(id)).slice(0, d.max);
      this.plan = null;
      if (t.length >= d.min && t.length) return { targets: t };
    }
    const rate = (id: string): number => {
      const t = b.unit(id);
      if (friendly) {
        switch (d.tag) {
          case 'healing_grace':
          case 'recover_one':
          case 'recover_ally':
          case 'punish_defend':
          case 'heal':
          case 'bless_life':
          case 'bless_shield':
            return (b.dying(t) ? 100 : 0) + (t.max - t.stamina) / t.max;
          case 'swordplay_ally':
            return t.freeStrike;
          case 'strike_now':
          case 'anvil':
            return t.surges * 2 + (t.hero?.classId === 'fury' ? 6 : 0) + t.chars.M;
          default:
            return t.surges === 0 ? 3 + b.highest(t) : 1;
        }
      }
      const o = d.options.find((x) => x.id === id);
      const ab = u.abilities.find((a) => a.id === d.tag);
      if (ab?.roll) return this.worth(u, ab, t, u.pos, b.modeFor(u, ab, t) ?? 'melee');
      if (d.tag === 'mark' || d.tag === 'judgment' || d.tag.startsWith('free_')) return (t.squad ? 0 : 20) + t.stamina - b.gap(u, t);
      let v = this.focus(u, t) * 10 - (t.squad ? 0 : t.stamina * 0.1);
      if (o?.odds) v += (o.odds[2]?.chance ?? 0) * 5;
      return v;
    };
    let ranked = ids.map((id) => ({ id, v: rate(id) })).sort((x, y) => y.v - x.v || x.id.localeCompare(y.id));
    if (d.tag === 'minion_target') {
      // Spread out unless somebody is nearly down: that is when extra minions pay off.
      const crowd = (id: string): number => this.squadPicks.get(id) ?? 0;
      if (this.squadRound !== `${b.round}:${u.squad}`) {
        this.squadRound = `${b.round}:${u.squad}`;
        this.squadPicks.clear();
      }
      ranked = ranked.map((r) => ({ id: r.id, v: crowd(r.id) ? u.freeStrike * this.focus(u, b.unit(r.id)) : r.v })).sort((x, y) => y.v - x.v || x.id.localeCompare(y.id));
      const pick = ranked[0];
      if (pick) this.squadPicks.set(pick.id, crowd(pick.id) + 1);
    }
    if (friendly && ['healing_grace', 'recover_one', 'recover_ally', 'punish_defend'].includes(d.tag)) {
      const need = ranked.filter((r) => {
        const t = b.unit(r.id);
        return t.recoveries > 0 && t.stamina <= t.max - Math.min(t.recoveryValue, 6);
      });
      const n = d.tag === 'healing_grace' ? Math.min(2, d.max) : 1;
      if (!need.length) return d.cancel || d.min === 0 ? { cancel: true } : { targets: ranked.slice(0, 1).map((r) => r.id) };
      return { targets: need.slice(0, n).map((r) => r.id) };
    }
    if (d.tag === 'lines_of_force' || d.min === 0 || d.max >= 1) return ranked.length ? { targets: ranked.slice(0, d.tag === 'strike_now' ? 1 : d.max).map((r) => r.id) } : { cancel: true };
    return { cancel: true };
  }
  private squadPicks = new Map<string, number>();
  private squadRound = '';

  private cell(d: Extract<Decision, { kind: 'cell' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    if (!d.cells.length) return d.skip ? { skip: true } : { cancel: true };
    if (d.tag === 'forced') {
      const t = b.unit(d.from ?? d.actor);
      const mine = t.side === u.side;
      // Slam enemies into things as hard as possible; otherwise throw them away from their friends' reach.
      let best = d.cells[0] as { x: number; y: number };
      let bv = -Infinity;
      for (const c of d.cells) {
        const dmg = Number(c.note?.match(/(\d+) damage/)?.[1] ?? 0);
        const into = /Slams into (?!the )/.test(c.note ?? '') ? b.at({ x: c.x, y: c.y }, t.id) : undefined;
        let v = mine ? -dmg : dmg * 2;
        if (into) v += into.side === u.side ? -dmg * 2.2 : dmg * 1.5;
        if (!dmg) v += Math.min(4, Math.min(...b.living('heroes').map((h) => gap({ x: c.x, y: c.y }, t.n, h.pos, h.n)))) * (u.side === 'heroes' ? 0.2 : -0.1);
        for (const z of b.zones) if (z.hurts === t.side && z.cells.has(key(c.x, c.y))) v += 3;
        if (v > bv) {
          bv = v;
          best = c;
        }
      }
      return bv > 0 || !d.skip ? { cell: { x: best.x, y: best.y } } : { skip: true };
    }
    if (d.tag === 'minion_move' || d.tag === 'minion_move_again') {
      const sig = u.abilities.find((a) => a.signature) as Ability;
      const ranged = !!sig.distance.ranged;
      const score = (p: Pt, warn: boolean): number => {
        const t = b.legalTargets(u, sig, p).map((x) => this.worth(u, sig, x, p, b.modeFor(u, sig, x, p) ?? 'melee'));
        const crowd = b.allies(u).filter((a) => gap(p, u.n, a.pos, a.n) <= 1).length * 0.3;
        return (t.length ? 20 + Math.max(...t) : 0) + this.standing(u, p) - (warn ? 5 : 0) - crowd;
      };
      const here = score(u.pos, false) + (ranged && b.legalTargets(u, sig).length ? 1.5 : 0); // archers like to stay put: it steadies the bow
      let best: Pt | null = null;
      let bv = here;
      for (const c of d.cells) {
        const v = score(c, !!c.bad);
        if (v > bv + 1e-9) {
          bv = v;
          best = { x: c.x, y: c.y };
        }
      }
      if (best && (bv >= 20 || ranged)) return { cell: best };
      // Can't reach anyone: get as close as possible.
      const dist = this.pathDistances(u);
      let bd = dist.get(key(u.pos.x, u.pos.y)) ?? Infinity;
      best = null;
      for (const c of d.cells) {
        const v = dist.get(key(c.x, c.y)) ?? Infinity;
        if (!c.bad && v < bd) {
          bd = v;
          best = { x: c.x, y: c.y };
        }
      }
      return best ? { cell: best } : { skip: true };
    }
    // Shifts and teleports: the best place to stand; staying put is an option when skipping is allowed.
    const who = d.from ? b.unit(d.from) : u;
    let best: Pt | null = null;
    let bv = d.skip ? this.standing(who, who.pos) + 0.3 : -Infinity;
    for (const c of d.cells) {
      let v = this.standing(who, c);
      if (c.note?.startsWith('Cover')) v += 4;
      if (d.tag === 'black_ash_teleport') v -= Math.min(...b.enemies(who).map((e) => gap(c, 1, e.pos, e.n))) * 0.4;
      if (v > bv) {
        bv = v;
        best = { x: c.x, y: c.y };
      }
    }
    if (best) return { cell: best };
    return d.skip ? { skip: true } : { cancel: true };
  }

  private area(d: Extract<Decision, { kind: 'area' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    if (this.plan && this.plan.action === d.tag && this.plan.area) {
      const i = d.areas.findIndex((a) => `${a.at.x},${a.at.y}` === this.plan?.area);
      this.plan = null;
      if (i >= 0) return { area: i };
    }
    const ab = u.abilities.find((a) => a.id === d.tag);
    let best = 0;
    let bv = -Infinity;
    d.areas.forEach((a, i) => {
      const v = a.hits.reduce((s, id) => s + (ab?.roll ? this.worth(u, ab, b.unit(id), u.pos, 'area') : 1 + (b.unit(id).max < 25 ? 0.2 : 0)), 0);
      if (v > bv) {
        bv = v;
        best = i;
      }
    });
    return { area: best };
  }

  private choose(d: Extract<Decision, { kind: 'choose' }>): string {
    const b = this.b;
    const u = d.actor ? b.unit(d.actor) : null;
    const has = (id: string): boolean => d.options.some((o) => o.id === id);
    switch (d.tag) {
      case 'react_damage': {
        // Use a reaction on a hit worth halving.
        const n = Number(d.prompt.match(/for (\d+)/)?.[1] ?? 0);
        const other = d.options.find((o) => o.id !== 'no');
        return other && (n >= 5 || (u && u.stamina <= n)) ? other.id : 'no';
      }
      case 'token_save':
        return b.tokens > 2 ? 'yes' : 'no';
      case 'pray':
        return u && u.stamina > u.max / 2 ? 'yes' : 'no';
      case 'blessing':
        return b.living('heroes').some((h) => b.dying(h) && h.recoveries > 0) ? 'life' : 'war';
      case 'malice': {
        if (has('tiny_stabs')) {
          const total = b.living('heroes').reduce((s, h) => s + b.enemies(h).filter((g) => b.gap(h, g) <= 1).length, 0);
          if (total >= 5) return 'tiny_stabs';
        }
        if (has('goblin_mode') && b.malice >= 5) {
          const far = b.living('foes').filter((g) => !b.enemies(g).some((h) => b.gap(g, h) <= b.speed(g) + 1)).length;
          if (far >= 3) return 'goblin_mode';
        }
        return 'no';
      }
      case 'practical':
        return has('zap') ? 'zap' : 'cancel';
      case 'reckless_safe':
        return b.malice >= 5 ? 'yes' : 'no';
      case 'grab_risk':
      case 'escape_risk':
        return 'yes';
      case 'more_recovery':
        return u && u.stamina <= u.max - u.recoveryValue ? 'yes' : 'no';
      case 'grace_more':
        return u && b.living('heroes').some((h) => b.dying(h)) ? 'yes' : 'no';
      case 'blink_far':
        return '0';
      case 'granted':
      case 'end_effect':
      case 'heal_how':
        return d.options[0]?.id ?? '';
      default:
        return has('yes') ? 'yes' : (d.options[0]?.id ?? '');
    }
  }

  private boost(d: Extract<Decision, { kind: 'boost' }>): Answer {
    const out: Record<string, number> = {};
    const groups = new Set<string>();
    for (const o of d.options) {
      if (o.group && groups.has(o.group)) continue;
      const t = this.b.units.find((x) => o.id.endsWith(`:${x.id}`));
      if (o.id.startsWith('guide') || o.id.startsWith('mark:dmg') || o.id === 'blood') out[o.id] = 1;
      else if (o.id.startsWith('surge:')) out[o.id] = o.max;
      else if (o.id.startsWith('token:') && t && this.b.tokens > 3 && t.stamina > 6 && !t.squad) out[o.id] = 1;
      else continue;
      if (o.group) groups.add(o.group);
    }
    return { boost: out };
  }
}
