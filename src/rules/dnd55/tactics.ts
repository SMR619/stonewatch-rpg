/**
 * Fixed tactics for D&D 5.5: score every sensible move, take the best, break ties the same way every
 * time. It plays the monsters, answers the Hint button, and plays both sides in robot tests.
 */
import type { Answer, Decision } from '../../core/decisions';
import { gap, type Pt } from '../../core/grid';
import type { Attack, Unit } from './data';
import type { Dnd55Battle } from './sim';

interface Plan {
  actor: string;
  at: Pt;
  action: string;
  target?: string;
  score: number;
}

export class Tactics {
  private plan: Plan | null = null;
  constructor(private readonly b: Dnd55Battle) {}

  decide(d: Decision): Answer {
    switch (d.kind) {
      case 'turn':
        return this.turn(d);
      case 'targets':
        return this.targets(d);
      case 'area':
        return this.area(d);
      case 'choose':
        return { id: this.choose(d) };
      case 'pickActor':
        return { id: d.options[0] ?? '' };
      case 'cell':
        return d.cells[0] ? { cell: d.cells[0] } : { skip: true };
      case 'boost':
        return { boost: {} };
    }
  }

  // ---------------------------------------------------------------- values

  /** How much hurting t is worth: hurting anyone counts, dropping someone counts more. */
  private value(t: Unit, damage: number): number {
    const left = t.hp + t.temp;
    return Math.min(damage, left) + (damage >= left ? 5 : 0) + (t.monster?.id === 'goblin_boss' ? 1 : 0) + (t.hero ? (1 - t.hp / t.max) * 2 : 0);
  }
  private hit(u: Unit, a: Attack, t: Unit, at: Pt): number {
    const o = this.b.odds(u, a, t, at);
    const sneak = u.hero?.features.includes('sneak_attack') && !u.turn.has('sneak') && (o.net === 1 || (o.net === 0 && this.b.allies(u).some((x) => x.hp > 0 && this.b.gap(x, t) <= 1))) ? 3.5 : 0;
    const avg = this.b.average(a, o.net === 1) + sneak;
    // Don't wake sleepers while others are up.
    const asleep = this.b.has(t, 'asleep') && this.b.enemies(u).some((e) => !this.b.incapacitated(e)) ? 0.6 : 1;
    return o.hit * this.value(t, avg) * asleep + (a.mastery === 'graze' ? (1 - o.hit) * (a.mod ?? 0) : 0) + (a.id === 'ray_of_frost' ? 0.5 : 0);
  }
  /** What standing at a square costs: soft heroes and archers stay back, everyone avoids crowds. */
  private danger(u: Unit, at: Pt): number {
    let n = 0;
    const soft = u.hero ? { wizard: 3, cleric: 1.2, rogue: 1.4, fighter: 0.4 }[u.hero.id] ?? 1 : u.monster?.id === 'goblin_minion' ? 0.4 : 0.9;
    for (const e of this.b.enemies(u)) {
      if (this.b.incapacitated(e)) continue;
      const g = gap(at, u.n, e.pos, e.n);
      if (g <= 1) n += soft;
      else if (g <= 7 && u.hero?.id === 'wizard') n += 0.35;
      if (this.b.grid.sight(e.pos, e.n, at, u.n) === 2) n += 0.12 * soft;
    }
    return n;
  }

  // ---------------------------------------------------------------- the turn

  private turn(d: Extract<Decision, { kind: 'turn' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    const can = new Map(d.actions.filter((a) => a.enabled).map((a) => [a.id, a]));
    const open = new Map(d.actions.filter((a) => a.enabled || a.why === 'No target in reach' || a.why === 'Nobody in reach').map((a) => [a.id, a]));
    const p = this.plan;
    if (p && p.actor === u.id && p.at.x === u.pos.x && p.at.y === u.pos.y && can.has(p.action)) return { action: p.action };
    this.plan = null;
    if (can.has('stand_up')) return { action: 'stand_up' };

    // Someone is dying: a word from afar beats everything else.
    if (u.side === 'heroes') {
      const down = b.allies(u).filter((x) => x.hp <= 0 && !x.dead);
      const low = b.allies(u).filter((x) => x.hp > 0 && x.hp <= x.max * 0.4);
      if (can.has('healing_word') && [...down, ...low].some((x) => b.gap(u, x) <= 12 && b.sight(u, x) > 0)) return { action: 'healing_word' };
      if (down.length && can.has('spark_heal')) return { action: 'spark_heal' };
      if (down.some((x) => b.gap(u, x) <= 1) && can.has('stabilize') && !u.slots) return { action: 'stabilize' };
      if (can.has('second_wind') && u.max - u.hp >= 8) return { action: 'second_wind' };
      if (can.has('bless') && !u.concentration && b.round === 1 && b.allies(u).filter((x) => x.hp > 0 && b.gap(u, x) <= 6 && b.sight(u, x) > 0).length >= 2) return { action: 'bless' };
    }

    const spots: Array<{ at: Pt; tax: number }> = [{ at: u.pos, tax: 0 }, ...d.moves.map((m) => ({ at: { x: m.x, y: m.y }, tax: 0.05 * m.cost + (m.warn ? 3.5 : 0) }))];
    let best: Plan | null = null;
    const offer = (at: Pt, action: string, score: number, target?: string): void => {
      if (score > 0.2 && (!best || score > best.score + 1e-9)) best = { actor: u.id, at: { ...at }, action, score, ...(target ? { target } : {}) };
    };
    const attacks = u.attacks.filter((a) => open.has(a.id));
    const swung = open.has('offhand') ? u.attacks.find((a) => a.light && !u.turn.has(`light:${a.id}`)) : undefined;
    const spells = u.spells.map((s) => ({ s, a: b.spellAttack(u, s) })).filter((x) => open.has(x.s.id));
    for (const { at, tax } of spots) {
      const cost = tax + this.danger(u, at);
      for (const t of b.enemies(u)) {
        if (t.hidden) continue;
        const sight = b.sight(u, t, at);
        if (!sight) continue;
        const times = u.monster?.multiattack ?? 1;
        for (const a of attacks) if (b.modeFor(u, a, t, at)) offer(at, a.id, this.hit(u, a, t, at) * times - cost, t.id);
        if (swung && b.modeFor(u, swung, t, at)) offer(at, 'offhand', this.hit(u, { ...swung, damage: swung.damage.map((x) => ({ ...x, plus: 0 })) }, t, at) - cost, t.id);
        for (const { s, a } of spells) {
          const g = gap(at, u.n, t.pos, t.n);
          if (g > s.range) continue;
          const slot = s.level > 0 ? 3.2 : 0; // a spell slot should buy a clearly better turn
          if (a) offer(at, s.id, this.hit(u, a, t, at) - slot - cost + (s.id === 'guiding_bolt' ? 1.5 : 0), t.id);
          if (s.id === 'sacred_flame') offer(at, s.id, b.failChance(t, 'dex', u.dc) * this.value(t, 4.5) - cost, t.id);
          if (s.id === 'magic_missile') offer(at, s.id, Math.max(this.value(t, 10.5), 0) - slot - cost, t.id);
        }
        if (open.has('spark_harm') && gap(at, u.n, t.pos, t.n) <= 6) {
          const f = b.failChance(t, 'con', u.dc);
          const n = 4.5 + u.mods.wis;
          offer(at, 'spark_harm', f * this.value(t, n) + (1 - f) * this.value(t, n / 2) - 2.2 - cost, t.id);
        }
      }
      for (const { s } of spells) {
        if (s.id !== 'burning_hands' && !(s.id === 'sleep' && !u.concentration)) continue;
        for (const r of b.spellAreas(u, s, at)) offer(at, s.id, this.areaScore(u, s.id, r.hits) - 3.2 - cost);
      }
    }
    const found = best as Plan | null;
    if (found) {
      this.plan = found;
      if (found.at.x !== u.pos.x || found.at.y !== u.pos.y) return { move: found.at };
      return { action: found.action };
    }
    // Another action once the first is spent.
    const acted = !d.actions.some((a) => a.slot === 'main' && a.why !== 'Already used this turn');
    if (acted && can.has('action_surge') && b.enemies(u).some((e) => b.gap(u, e) <= 1)) return { action: 'action_surge' };
    if (can.has('shield_of_faith') && !u.concentration && b.allies(u).some((x) => x.hero?.id === 'fighter' && x.hp > 0)) return { action: 'shield_of_faith' };
    if (!acted) return this.approach(u, d, can);
    // Leftovers: slip away and hide if that is cheap.
    if (can.has('bonus_hide')) return { action: 'bonus_hide' };
    const here = this.danger(u, u.pos);
    if (can.has('bonus_disengage') && b.enemies(u).some((e) => b.gap(u, e) <= 1) && u.hero?.id === 'rogue' && b.budget.move >= 2) return { action: 'bonus_disengage' };
    const safer = d.moves.filter((m) => !m.warn).map((m) => ({ m, n: this.danger(u, m) + (can.has('bonus_hide') || !d.actions.some((a) => a.id === 'bonus_hide') || b.enemies(u).some((e) => b.grid.sight(e.pos, e.n, m, u.n) === 2) ? 0.4 : 0) + 0.03 * m.cost })).sort((x, y) => x.n - y.n)[0];
    if (safer && safer.n < here - 0.45 && u.hero?.id !== 'fighter' && !u.turn.has('settled')) {
      u.turn.add('settled');
      return { move: safer.m };
    }
    return { end: true };
  }

  /** Nothing can be hurt this turn: close in, dashing if it is far. */
  private approach(u: Unit, d: Extract<Decision, { kind: 'turn' }>, can: Map<string, unknown>): Answer {
    const b = this.b;
    const foes = b.enemies(u).filter((e) => !e.hidden);
    if (!foes.length) return { end: true };
    const far = (p: Pt): number => Math.min(...foes.map((e) => gap(p, u.n, e.pos, e.n)));
    const soft = u.hero?.id === 'wizard' || u.hero?.id === 'cleric';
    const m = d.moves.filter((x) => !x.warn).map((x) => ({ x, n: Math.abs(far(x) - (soft ? 8 : 1)) + 0.01 * x.cost })).sort((p, q) => p.n - q.n)[0];
    if (m && m.n < Math.abs(far(u.pos) - (soft ? 8 : 1)) - 0.5) return { move: m.x };
    if (!d.moves.length && !soft && far(u.pos) > 1) {
      if (can.has('bonus_dash')) return { action: 'bonus_dash' };
      if (can.has('dash') && far(u.pos) > 4) return { action: 'dash' };
    }
    return can.has('dodge') ? { action: 'dodge' } : { end: true };
  }

  private areaScore(u: Unit, spell: string, hits: Unit[]): number {
    let n = 0;
    for (const t of hits) {
      if (spell === 'sleep') n += this.b.incapacitated(t) ? 0 : this.b.failChance(t, 'wis', u.dc) * Math.min(7, 3 + t.hp / 4);
      else {
        const f = this.b.failChance(t, 'dex', u.dc);
        const v = f * this.value(t, 10.5) + (1 - f) * this.value(t, 5);
        n += t.side === u.side ? -2.5 * v : v;
      }
    }
    return n;
  }

  // ---------------------------------------------------------------- answers

  private targets(d: Extract<Decision, { kind: 'targets' }>): Answer {
    const b = this.b;
    const u = b.unit(d.actor);
    const p = this.plan;
    const units = d.options.map((o) => b.unit(o.id));
    const need = (x: Unit): number => (x.hp <= 0 ? 100 : 0) + (1 - x.hp / x.max) * 10;
    if (['healing_word', 'cure_wounds', 'spark_heal'].includes(d.tag)) return { targets: [[...units].sort((x, y) => need(y) - need(x))[0]?.id ?? ''] };
    if (d.tag === 'bless') return { targets: [...units].sort((x, y) => y.attacks.length + y.hp - x.attacks.length - x.hp).slice(0, d.max).map((x) => x.id) };
    if (d.tag === 'shield_of_faith') return { targets: [(units.find((x) => x.hero?.id === 'fighter') ?? units[0])?.id ?? ''] };
    if (d.tag === 'magic_missile') {
      // Spread darts over minions one dart is likely to finish.
      const weak = units.filter((x) => x.hp <= 3).slice(0, 3);
      if (weak.length > 1) return { targets: weak.map((x) => x.id) };
    }
    if (p?.target && d.options.some((o) => o.id === p.target)) {
      const id = p.target;
      if (d.tag !== 'goblin_multi') this.plan = null;
      return { targets: [id] };
    }
    const a = u.attacks.find((x) => x.id === d.tag);
    const score = (t: Unit): number => (a ? this.hit(u, a, t, u.pos) : this.value(t, 5));
    return { targets: [[...units].sort((x, y) => score(y) - score(x))[0]?.id ?? ''] };
  }

  private area(d: Extract<Decision, { kind: 'area' }>): Answer {
    this.plan = null;
    const u = this.b.unit(d.actor);
    let best = 0;
    let top = -Infinity;
    d.areas.forEach((a, i) => {
      const s = this.areaScore(u, d.tag, a.hits.map((h) => this.b.unit(h)));
      if (s > top) {
        top = s;
        best = i;
      }
    });
    return { area: best };
  }

  private choose(d: Extract<Decision, { kind: 'choose' }>): string {
    const first = d.options[0]?.id ?? '';
    const u = this.b.unit(d.actor);
    if (d.tag === 'shield') return u.slots > 0 ? 'yes' : 'no';
    if (d.tag === 'opportunity') return 'no'; // the wizard keeps the reaction for Shield
    if (d.tag === 'redirect') return d.options.filter((o) => o.id !== 'no').map((o) => this.b.unit(o.id)).sort((a, b) => a.hp - b.hp)[0]?.id ?? 'no';
    if (d.tag === 'shove_how') return 'prone';
    return first;
  }
}
