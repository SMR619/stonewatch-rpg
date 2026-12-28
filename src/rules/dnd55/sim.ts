/**
 * D&D 5.5 combat, from the free rules (SRD 5.2.1). Squares are 5 feet. Same contract as every other
 * rules mode: it asks Decisions, takes Answers and reports GameEvents, with one seeded dice roller.
 */
import type { ActionView, Answer, BattleResult, BattleView, CellOption, Decision, Flow, GameEvent, MoveOption, QuickPlan, Side, StatusView, TargetOption, Tone, UnitView } from '../../core/decisions';
import { DIRS, Grid, footprint, gap, key, parseMap, reachable, type Pt, type Terrain } from '../../core/grid';
import type { Rng } from '../../core/rng';
import type { BattleSim } from '../../core/runner';
import { CONDITIONS, FEATURES, MASTERIES, makeFoe, makeHero, must, SPELLS, signed, type Attack, type Effect, type EffectId, type SpellData, type Stat, type Unit } from './data';
import { Tactics } from './tactics';

export interface Encounter {
  id: string;
  name: string;
  intro: string;
  map: string[];
  legend: Record<string, Terrain>;
  heroStarts: Array<[number, number]>;
  foes: Array<{ monster: string; at: [number, number]; hard?: boolean }>;
}
export interface Dnd55Setup {
  encounter: Encounter;
  heroes: string[];
  hard?: boolean;
}

interface Budget {
  action: number;
  /** Action Surge's extra action: anything but Magic. */
  surge: number;
  bonus: number;
  move: number;
  /** A spell slot was used this turn: only one a turn. */
  slot: boolean;
}
export interface Odds {
  adv: string[];
  dis: string[];
  net: -1 | 0 | 1;
  /** Armor Class against this attack, cover included. */
  ac: number;
  hit: number;
  crit: number;
}
type Listed = ActionView & { run: () => Flow<boolean>; attack?: Attack };

const COLORS: Record<string, string> = { fire: '#DF8A20', cold: '#94ABD1', radiant: '#EBE4AD', force: '#C09BCA', piercing: '#E8E7D9', slashing: '#E8E7D9', bludgeoning: '#E8E7D9' };
const cond = (id: string): string => must(CONDITIONS, id).text;
const EFFECTS: Record<EffectId, { name: string; text: () => string; good?: boolean }> = {
  prone: { name: 'Prone', text: () => cond('prone') },
  dodge: { name: 'Dodging', text: () => 'Attacks against it have Disadvantage, and it has Advantage on Dexterity saves.', good: true },
  disengaged: { name: 'Disengaged', text: () => 'Moving away draws no Opportunity Attacks this turn.', good: true },
  helped: { name: 'Distracted', text: () => 'The next attack against it by an ally of the helper has Advantage.' },
  vex: { name: 'Vexed', text: () => must(MASTERIES, 'vex').text },
  sap: { name: 'Sapped', text: () => 'Disadvantage on its next attack.' },
  slow: { name: 'Slowed', text: () => 'Speed is 10 feet (2 squares) lower.' },
  frost: { name: 'Slowed', text: () => 'Ray of Frost: Speed is 10 feet (2 squares) lower.' },
  guided: { name: 'Lit up', text: () => 'Guiding Bolt: the next attack against it has Advantage.' },
  bless: { name: 'Blessed', text: () => 'Adds 1d4 to attack rolls and saving throws.', good: true },
  shield_of_faith: { name: 'Shield of Faith', text: () => '+2 Armor Class.', good: true },
  shield: { name: 'Shield', text: () => '+5 Armor Class until its next turn.', good: true },
  drowsy: { name: 'Dazed', text: () => `Drowsy from Sleep: Incapacitated, and falls asleep on a second failed save. ${cond('incapacitated')}` },
  asleep: { name: 'Asleep', text: () => `Wakes if hurt or shaken. ${cond('unconscious')}` },
};

export class Dnd55Battle implements BattleSim {
  readonly grid: Grid;
  readonly units: Unit[] = [];
  order: Unit[] = [];
  round = 0;
  current: Unit | null = null;
  budget: Budget = { action: 0, surge: 0, bonus: 0, move: 0, slot: false };
  private events: GameEvent[] = [];
  readonly tactics: Tactics;

  constructor(readonly setup: Dnd55Setup, readonly rng: Rng) {
    const enc = setup.encounter;
    this.grid = new Grid(parseMap(enc.map, enc.legend));
    setup.heroes.forEach((h, i) => {
      const s = enc.heroStarts[i];
      if (!s) throw new Error('The map has no starting square for this many heroes');
      this.units.push(makeHero(h, { x: s[0], y: s[1] }));
    });
    const used = new Map<string, number>();
    enc.foes.filter((f) => !f.hard || setup.hard).forEach((f, i) => {
      const u = makeFoe(`foe${i + 1}`, f.monster, '', { x: f.at[0], y: f.at[1] });
      const n = (used.get(f.monster) ?? 0) + 1;
      used.set(f.monster, n);
      const alone = enc.foes.filter((x) => x.monster === f.monster).length === 1;
      u.name = `${u.monster?.name}${alone ? '' : ` ${n}`}`;
      this.units.push(u);
    });
    for (const u of this.units) if (!this.grid.fits(u.pos, u.n) || this.at(u.pos, u.id)) throw new Error(`${u.name} can't start at ${u.pos.x},${u.pos.y}`);
    this.tactics = new Tactics(this);
  }

  // ---------------------------------------------------------------- basics

  log(text: string, tone: Tone = 'plain'): void {
    this.events.push({ t: 'log', text, tone });
  }
  emit(e: GameEvent): void {
    this.events.push(e);
  }
  drainEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
  unit(id: string): Unit {
    const u = this.units.find((x) => x.id === id);
    if (!u) throw new Error(`No creature "${id}"`);
    return u;
  }
  living(side?: Side): Unit[] {
    return this.units.filter((u) => !u.dead && (!side || u.side === side));
  }
  /** Still fighting: alive and above 0 Hit Points. */
  up(side: Side): Unit[] {
    return this.living(side).filter((u) => u.hp > 0);
  }
  enemies(u: Unit): Unit[] {
    return this.up(u.side === 'heroes' ? 'foes' : 'heroes');
  }
  allies(u: Unit): Unit[] {
    return this.living(u.side).filter((x) => x !== u);
  }
  at(p: Pt, except?: string): Unit | undefined {
    return this.units.find((u) => !u.dead && u.id !== except && p.x >= u.pos.x && p.y >= u.pos.y && p.x < u.pos.x + u.n && p.y < u.pos.y + u.n);
  }
  gap(a: Unit, b: Unit, at: Pt = a.pos): number {
    return gap(at, a.n, b.pos, b.n);
  }
  sight(a: Unit, b: Unit, at: Pt = a.pos): 0 | 1 | 2 {
    return this.grid.sight(at, a.n, b.pos, b.n);
  }
  has(u: Unit, id: EffectId): Effect | undefined {
    return u.effects.find((e) => e.id === id);
  }
  feature(u: Unit, id: string): boolean {
    return !!u.hero?.features.includes(id);
  }
  out(u: Unit): boolean {
    return u.hp <= 0 || !!this.has(u, 'asleep');
  }
  incapacitated(u: Unit): boolean {
    return this.out(u) || !!this.has(u, 'drowsy');
  }
  prone(u: Unit): boolean {
    return !!this.has(u, 'prone') || this.out(u);
  }
  speed(u: Unit): number {
    if (this.out(u)) return 0;
    return Math.max(0, u.speed - (this.has(u, 'slow') ? 2 : 0) - (this.has(u, 'frost') ? 2 : 0));
  }
  put(u: Unit, id: EffectId, src: Unit, ends: Effect['ends']): void {
    u.effects = u.effects.filter((e) => e.id !== id || (id === 'vex' && e.src !== src.id));
    u.effects.push({ id, src: src.id, ends, ...(this.current === src ? { fresh: true } : {}) });
  }
  drop(u: Unit, id: EffectId): void {
    u.effects = u.effects.filter((e) => e.id !== id);
  }
  acOf(u: Unit): number {
    return u.ac + (this.has(u, 'shield_of_faith') ? 2 : 0) + (this.has(u, 'shield') ? 5 : 0);
  }

  // ---------------------------------------------------------------- dice

  /** A d20 test: Advantage, Disadvantage, the halfling's Luck. */
  d20(u: Unit, net: -1 | 0 | 1): { roll: number; dice: number[] } {
    const one = (): number => {
      const d = this.rng.die(20);
      return d === 1 && this.feature(u, 'luck') ? this.rng.die(20) : d;
    };
    const dice = net === 0 ? [one()] : [one(), one()];
    return { roll: net === 1 ? Math.max(...dice) : Math.min(...dice), dice };
  }
  sum(count: number, die: number): number {
    return this.rng.dice(count, die).reduce((a, b) => a + b, 0);
  }

  /** True if the save succeeds. */
  save(u: Unit, stat: Stat, dc: number, what: string, cover = 0): boolean {
    if (this.out(u) && (stat === 'str' || stat === 'dex')) {
      this.log(`${u.name} can't move and fails the save.`, 'plain');
      return false;
    }
    const { roll } = this.d20(u, stat === 'dex' && this.has(u, 'dodge') && !this.incapacitated(u) ? 1 : 0);
    const bless = this.has(u, 'bless') ? this.sum(1, 4) : 0;
    const total = roll + u.saves[stat] + bless + (stat === 'dex' ? cover : 0);
    const ok = total >= dc;
    this.log(`${u.name} saves against ${what}: ${total} against ${dc}, ${ok ? 'success' : 'failure'}.`, 'roll');
    return ok;
  }
  /** Chance from 0 to 1 that a save fails. */
  failChance(u: Unit, stat: Stat, dc: number): number {
    if (this.out(u) && (stat === 'str' || stat === 'dex')) return 1;
    const f = Math.max(0, Math.min(1, (dc - u.saves[stat] - 1) / 20));
    return stat === 'dex' && this.has(u, 'dodge') ? f * f : f;
  }

  // ---------------------------------------------------------------- the fight

  *run(): Flow<BattleResult> {
    this.log(this.setup.encounter.intro, 'info');
    const rolled = new Map<string, number>();
    for (const u of this.units) {
      // Identical monsters share one roll.
      const kind = u.monster?.id ?? u.id;
      const r = rolled.get(kind) ?? this.d20(u, 0).roll + u.init;
      rolled.set(kind, r);
      u.initRoll = r;
    }
    this.order = [...this.units].sort((a, b) => b.initRoll - a.initRoll || b.init - a.init || (a.side === b.side ? 0 : a.side === 'heroes' ? -1 : 1));
    this.log(`Initiative: ${[...new Set(this.order.map((u) => `${u.monster ? `${u.monster.name}${this.units.filter((x) => x.monster === u.monster).length > 1 ? 's' : ''}` : u.name} ${u.initRoll}`))].join(', ')}.`, 'roll');
    for (;;) {
      this.round++;
      if (this.round > 60) return { winner: 'draw', rounds: this.round - 1 };
      this.emit({ t: 'round', n: this.round });
      this.log(`Round ${this.round}`, 'big');
      for (const u of this.units) u.acted = false;
      for (const u of this.order) {
        if (u.dead) continue;
        yield* this.takeTurn(u);
        const w = this.over();
        if (w) {
          this.log(w === 'heroes' ? `Victory in round ${this.round}.` : 'The heroes have fallen.', 'big');
          return { winner: w, rounds: this.round };
        }
      }
    }
  }

  over(): Side | null {
    if (!this.up('foes').length) return 'heroes';
    if (!this.up('heroes').length) return 'foes';
    return null;
  }

  private *takeTurn(u: Unit): Flow {
    this.current = u;
    u.reaction = true;
    u.turn.clear();
    this.emit({ t: 'turn', id: u.id });
    for (const x of this.units) x.effects = x.effects.filter((e) => !(e.src === u.id && e.ends === 'srcStart'));
    this.budget = { action: 1, surge: 0, bonus: 1, move: this.speed(u), slot: false };
    if (u.hp <= 0) this.deathSave(u);
    if (u.hp > 0 && !this.incapacitated(u)) {
      if (!u.turn.has('woke')) this.log(`${u.name} acts.`, u.side === 'heroes' ? 'big' : 'plain');
      this.budget.move = this.speed(u);
      yield* this.turnLoop(u);
    } else if (u.hp > 0) this.log(`${u.name} can't act.`, 'plain');
    if (!u.dead) this.endTurn(u);
    u.acted = true;
    this.current = null;
  }

  private endTurn(u: Unit): void {
    // Sleep: a second failed save at the end of the turn.
    const d = this.has(u, 'drowsy');
    if (d) {
      const caster = this.unit(d.src);
      this.drop(u, 'drowsy');
      if (this.save(u, 'wis', caster.dc, 'Sleep')) this.log(`${u.name} shakes off the spell.`, u.side === 'heroes' ? 'good' : 'bad');
      else {
        this.put(u, 'asleep', caster, 'conc');
        this.put(u, 'prone', caster, 'stays');
        this.log(`${u.name} falls asleep.`, u.side === 'heroes' ? 'bad' : 'good');
        this.emit({ t: 'status', id: u.id, text: 'asleep', good: false });
      }
    }
    for (const x of this.units)
      x.effects = x.effects.filter((e) => {
        if (x === u && e.ends === 'selfTurn') return false;
        if (e.src !== u.id || e.ends !== 'srcEnd') return true;
        if (!e.fresh) return false;
        e.fresh = false;
        return true;
      });
  }

  private deathSave(u: Unit): void {
    if (u.stable) {
      this.log(`${u.name} is stable, but still down.`, 'plain');
      return;
    }
    const { roll } = this.d20(u, 0);
    const total = roll + (this.has(u, 'bless') ? this.sum(1, 4) : 0);
    if (roll === 20) {
      this.log(`${u.name} rolls a 20 and wakes up with 1 Hit Point!`, 'good');
      this.heal(u, 1);
      return;
    }
    if (roll === 1) u.deathBad += 2;
    else if (total >= 10) u.deathOk++;
    else u.deathBad++;
    this.log(`${u.name} fights for life: ${total}. ${Math.min(3, u.deathOk)} successes, ${Math.min(3, u.deathBad)} failures.`, total >= 10 && roll !== 1 ? 'good' : 'bad');
    if (u.deathBad >= 3) this.die(u);
    else if (u.deathOk >= 3) {
      u.stable = true;
      u.deathOk = 0;
      u.deathBad = 0;
      this.log(`${u.name} is stable.`, 'good');
    }
  }

  private die(u: Unit): void {
    u.dead = true;
    this.log(`${u.name} ${u.side === 'heroes' ? 'dies' : 'falls'}.`, u.side === 'heroes' ? 'bad' : 'good');
    this.emit({ t: 'down', id: u.id });
    this.endConcentration(u);
    for (const x of this.units) x.effects = x.effects.filter((e) => !(e.src === u.id && (e.id === 'vex' || e.id === 'helped')));
  }

  // ---------------------------------------------------------------- damage and healing

  hurt(t: Unit, n: number, src: Unit | null, type: string, crit = false): void {
    if (t.dead) return;
    n = Math.max(0, Math.floor(n));
    const soak = Math.min(t.temp, n);
    t.temp -= soak;
    const left = n - soak;
    const wasDown = t.hp <= 0;
    let over = 0;
    if (!wasDown) {
      over = left - t.hp;
      t.hp = Math.max(0, t.hp - left);
    }
    this.log(`${t.name} takes ${n} ${type} damage.`, t.side === 'heroes' ? 'bad' : 'good');
    this.emit({ t: 'damage', id: t.id, n, type, hp: t.hp, temp: t.temp });
    if (n > 0 && (this.has(t, 'asleep') || this.has(t, 'drowsy'))) {
      this.drop(t, 'asleep');
      this.drop(t, 'drowsy');
      this.log(`${t.name} wakes up.`, 'plain');
    }
    if (wasDown) {
      if (n <= 0) return;
      t.stable = false;
      t.deathBad += crit ? 2 : 1;
      if (left >= t.max || t.deathBad >= 3) this.die(t);
      return;
    }
    if (t.hp > 0) {
      if (n > 0 && t.concentration) {
        const dc = Math.min(30, Math.max(10, Math.floor(n / 2)));
        if (!this.save(t, 'con', dc, `losing ${must(SPELLS, t.concentration).name}`)) this.endConcentration(t, true);
      }
      return;
    }
    if (!t.hero) {
      this.die(t);
      return;
    }
    if (over >= t.max) {
      this.die(t);
      return;
    }
    if ((t.uses['relentless_endurance'] ?? 0) > 0) {
      t.uses['relentless_endurance'] = 0;
      t.hp = 1;
      this.log(`${t.name} refuses to go down: 1 Hit Point left.`, 'good');
      this.emit({ t: 'heal', id: t.id, n: 0, hp: 1, temp: t.temp });
      return;
    }
    this.endConcentration(t);
    t.hidden = false;
    t.deathOk = 0;
    t.deathBad = 0;
    this.put(t, 'prone', t, 'stays');
    this.log(`${t.name} is down!`, 'bad');
    this.emit({ t: 'status', id: t.id, text: 'down', good: false });
  }

  heal(t: Unit, n: number): void {
    const was = t.hp;
    t.hp = Math.min(t.max, t.hp + n);
    t.deathOk = 0;
    t.deathBad = 0;
    t.stable = false;
    this.log(`${t.name} regains ${t.hp - was} Hit Points${was <= 0 ? ' and wakes up' : ''}.`, 'good');
    this.emit({ t: 'heal', id: t.id, n: t.hp - was, hp: t.hp, temp: t.temp });
  }

  private endConcentration(u: Unit, say = false): void {
    if (!u.concentration) return;
    if (say) this.log(`${u.name} loses ${must(SPELLS, u.concentration).name}.`, 'bad');
    u.concentration = null;
    for (const x of this.units) x.effects = x.effects.filter((e) => !(e.src === u.id && e.ends === 'conc'));
    for (const x of this.units) x.effects = x.effects.filter((e) => !(e.src === u.id && e.id === 'drowsy'));
  }

  // ---------------------------------------------------------------- moving

  private stepCost(u: Unit, a: Pt, b: Pt): number {
    if (!this.grid.fits(b, u.n) || this.grid.cutsCorner(a, b, u.n)) return Infinity;
    let c = 1;
    for (const q of footprint(b, u.n)) {
      const o = this.at(q, u.id);
      if (o && o.side !== u.side) {
        if (!this.incapacitated(o)) return Infinity;
        c = 2;
      }
      const t = this.grid.at(q.x, q.y);
      if (t === 'difficult' || t === 'hazard') c = 2;
    }
    return c + (this.has(u, 'prone') ? 1 : 0); // crawling
  }
  private canStand(u: Unit, p: Pt): boolean {
    return footprint(p, u.n).every((c) => !this.at(c, u.id));
  }
  /** Enemies that could strike as u steps from a to b. */
  private watchers(u: Unit, a: Pt, b: Pt): Unit[] {
    if (this.has(u, 'disengaged') || u.hidden) return [];
    return this.enemies(u).filter((e) => e.reaction && !this.incapacitated(e) && e.attacks.some((x) => x.reach) && gap(a, u.n, e.pos, e.n) <= 1 && gap(b, u.n, e.pos, e.n) > 1 && this.grid.sight(e.pos, e.n, a, u.n) > 0);
  }

  moves(u: Unit, budget = this.budget.move): MoveOption[] {
    if (budget <= 0) return [];
    const safe = reachable(u.pos, budget, (a, b) => (this.watchers(u, a, b).length ? Infinity : this.stepCost(u, a, b)));
    const all = reachable(u.pos, budget, (a, b) => this.stepCost(u, a, b));
    const out: MoveOption[] = [];
    for (const [k, r] of all) {
      const p = { x: k % 1024, y: Math.floor(k / 1024) };
      if (!r.path.length || !this.canStand(u, p)) continue;
      const s = safe.get(k);
      if (s) out.push({ ...p, cost: s.cost, path: s.path });
      else {
        const who = new Set<string>();
        let from = u.pos;
        for (const q of r.path) {
          for (const w of this.watchers(u, from, q)) who.add(w.name);
          from = q;
        }
        out.push({ ...p, cost: r.cost, path: r.path, warn: `${[...who].join(', ')} can strike you on the way` });
      }
    }
    return out;
  }

  private *walk(u: Unit, m: MoveOption): Flow {
    let done: Pt[] = [];
    const flush = (): void => {
      if (done.length) this.emit({ t: 'step', id: u.id, path: done, how: 'walk' });
      done = [];
    };
    for (const p of m.path) {
      for (const w of this.watchers(u, u.pos, p)) {
        const best = [...w.attacks].filter((a) => a.reach).sort((a, b) => this.average(b) - this.average(a))[0];
        if (!best || w.hidden) continue;
        // Only a hero with another use for the reaction is asked.
        if (w.side === 'heroes' && w.spells.some((s) => s.time === 'reaction') && w.slots > 0) {
          flush();
          if (!(yield* this.offer(w, 'opportunity', `${u.name} steps away from ${w.name}`, 'Striking uses your reaction, so no Shield until your next turn.', `Strike with ${best.name}`))) continue;
        }
        flush();
        w.reaction = false;
        this.log(`${w.name} strikes as ${u.name} moves away.`, 'plain');
        yield* this.strike(w, u, best, 'melee');
        if (this.incapacitated(u) || u.dead) return;
      }
      const cost = this.stepCost(u, u.pos, p);
      this.budget.move -= cost;
      u.pos = { ...p };
      done.push({ ...p });
    }
    flush();
    if (u.hidden && this.enemies(u).some((e) => this.sight(e, u) === 2)) {
      u.hidden = false;
      this.log(`${u.name} steps into the open.`, 'plain');
    }
  }

  private shove(src: Unit, t: Unit, n: number): void {
    const path: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const next = DIRS.map((d) => ({ x: t.pos.x + d.x, y: t.pos.y + d.y }))
        .filter((p) => gap(src.pos, src.n, p, t.n) > gap(src.pos, src.n, t.pos, t.n) && this.grid.fits(p, t.n) && !this.grid.cutsCorner(t.pos, p, t.n) && this.canStand(t, p))
        .sort((a, b) => Math.hypot(b.x - src.pos.x, b.y - src.pos.y) - Math.hypot(a.x - src.pos.x, a.y - src.pos.y))[0];
      if (!next) break;
      t.pos = next;
      path.push(next);
    }
    if (path.length) this.emit({ t: 'step', id: t.id, path, how: 'forced' });
  }

  // ---------------------------------------------------------------- attacks

  modeFor(u: Unit, a: Attack, t: Unit, at: Pt = u.pos): 'melee' | 'ranged' | null {
    const g = this.gap(u, t, at);
    if (a.reach && g <= a.reach) return 'melee';
    if (a.range && g <= (a.long ?? a.range)) return 'ranged';
    return null;
  }

  average(a: Attack, adv = false): number {
    return a.damage.reduce((n, d) => n + (d.ifAdvantage && !adv ? 0 : d.count * (d.die + 1) / 2 + d.plus), 0);
  }

  /** Everything that helps or hinders one attack, and the chance to hit. */
  odds(u: Unit, a: Attack, t: Unit, at: Pt = u.pos): Odds {
    const mode = this.modeFor(u, a, t, at) ?? 'ranged';
    const adv: string[] = [];
    const dis: string[] = [];
    const g = this.gap(u, t, at);
    if (u.hidden) adv.push('hidden');
    if (this.out(t)) adv.push(t.hp <= 0 ? 'target is down' : 'target asleep');
    if (this.prone(t)) (g <= 1 ? adv : dis).push('target prone');
    if (this.has(t, 'guided')) adv.push('lit up');
    if (t.effects.some((e) => e.id === 'helped' && this.unit(e.src).side === u.side && e.src !== u.id)) adv.push('distracted');
    if (t.effects.some((e) => e.id === 'vex' && e.src === u.id)) adv.push('Vex');
    if (this.has(u, 'prone')) dis.push('prone');
    if (this.has(u, 'sap')) dis.push('sapped');
    if (this.has(t, 'dodge') && !this.incapacitated(t) && !u.hidden) dis.push('target dodging');
    if (mode === 'ranged' && this.enemies(u).some((e) => gap(at, u.n, e.pos, e.n) <= 1 && !this.incapacitated(e))) dis.push('enemy next to you');
    if (mode === 'ranged' && a.range && g > a.range) dis.push('long range');
    const net = adv.length && dis.length ? 0 : adv.length ? 1 : dis.length ? -1 : 0;
    const ac = this.acOf(t) + (this.sight(u, t, at) === 1 ? 2 : 0);
    const need = Math.max(2, Math.min(20, ac - a.toHit));
    const flat = (21 - need) / 20;
    const luck = this.feature(u, 'luck') ? 1 / 20 : 0;
    const one = flat + luck * flat;
    const c1 = 1 / 20 + luck / 20;
    const roll = (p: number): number => (net === 1 ? 1 - (1 - p) ** 2 : net === -1 ? p * p : p);
    const hit = this.has(u, 'bless') ? roll(Math.min(0.95 + luck, one + 2.5 / 20)) : roll(one);
    return { adv, dis, net, ac, hit, crit: this.out(t) && g <= 1 ? hit : roll(c1) };
  }

  legal(u: Unit, a: Attack, at: Pt = u.pos): Unit[] {
    return this.enemies(u).filter((t) => !t.hidden && this.modeFor(u, a, t, at) && this.sight(u, t, at) > 0);
  }

  attackOption(u: Unit, a: Attack, t: Unit, at: Pt = u.pos): TargetOption {
    const o = this.odds(u, a, t, at);
    const notes: string[] = [];
    if (o.adv.length) notes.push(`Advantage: ${o.adv.join(', ')}`);
    if (o.dis.length) notes.push(`Disadvantage: ${o.dis.join(', ')}`);
    if (this.sight(u, t, at) === 1) notes.push('Behind cover: +2 Armor Class');
    const sneak = this.sneaks(u, a, t, o.net, at);
    const dice = (x: number): string => a.damage.filter((d) => !d.ifAdvantage || o.net === 1).map((d) => `${d.count * x}d${d.die}${d.plus ? signed(d.plus) : ''}`).join(' + ') + (sneak ? ` + ${x}d6 sneak attack` : '');
    const miss = a.mastery === 'graze' && a.mod ? `${a.mod} damage (Graze)` : 'nothing';
    return { id: t.id, notes, odds: [{ label: 'Miss', chance: 1 - o.hit, result: `Miss: ${miss}` }, { label: 'Hit', chance: o.hit - o.crit, result: `Hit: ${dice(1)}` }, { label: 'Critical', chance: o.crit, result: `Critical: ${dice(2)}` }] };
  }

  private sneaks(u: Unit, a: Attack, t: Unit, net: number, at: Pt = u.pos): boolean {
    if (!this.feature(u, 'sneak_attack') || u.turn.has('sneak') || a.spell) return false;
    if (!a.finesse && !(a.range && !a.reach)) return false;
    void at;
    return net === 1 || (net === 0 && this.allies(u).some((x) => x.hp > 0 && !this.incapacitated(x) && this.gap(x, t) <= 1));
  }

  *strike(u: Unit, target: Unit, a: Attack, mode: 'melee' | 'ranged', extra: { offhand?: boolean } = {}): Flow {
    let t = target;
    // The goblin boss pulls an ally in front of itself.
    if (t.monster?.traits.some((x) => x.name === 'Redirect Attack') && t.reaction && !this.incapacitated(t) && !u.hidden) {
      const near = this.allies(t).filter((x) => this.gap(x, t) <= 1 && x.n === 1);
      const pick = near.length ? yield* this.choose(t, 'redirect', 'Redirect the attack?', '', [{ id: 'no', label: 'No' }, ...near.map((x) => ({ id: x.id, label: x.name }))]) : 'no';
      const shieldman = near.find((x) => x.id === pick);
      if (shieldman) {
        t.reaction = false;
        const p = t.pos;
        t.pos = shieldman.pos;
        shieldman.pos = p;
        this.log(`${t.name} yanks ${shieldman.name} into the way!`, 'bad');
        this.emit({ t: 'step', id: t.id, path: [{ ...t.pos }], how: 'shift' });
        this.emit({ t: 'step', id: shieldman.id, path: [{ ...p }], how: 'shift' });
        t = shieldman;
      }
    }
    const o = this.odds(u, a, t);
    this.log(`${u.name} attacks ${t.name}: ${a.name}.`, 'plain');
    const type = a.damage[0]?.type ?? 'piercing';
    this.emit({ t: 'strike', id: u.id, targets: [t.id], style: a.spell ? 'magic' : mode, color: COLORS[type] ?? '#E8E7D9' });
    u.hidden = false;
    // One-use helps and hindrances are spent by this roll.
    t.effects = t.effects.filter((e) => e.id !== 'guided' && !(e.id === 'vex' && e.src === u.id) && !(e.id === 'helped' && e.src !== u.id && this.unit(e.src).side === u.side));
    this.drop(u, 'sap');
    const { roll, dice } = this.d20(u, o.net);
    const bless = this.has(u, 'bless') ? this.sum(1, 4) : 0;
    const total = roll + a.toHit + bless;
    const closeCrit = this.out(t) && this.gap(u, t) <= 1;
    let hit = roll === 20 || (roll !== 1 && total >= o.ac);
    this.emit({ t: 'roll', id: u.id, dice, bonus: a.toHit + bless, total, label: a.name, crit: roll === 20 });
    this.log(`Roll ${dice.join(o.net === 1 ? ' or better ' : ' or worse ')} ${signed(a.toHit)}${bless ? ` +${bless} (Bless)` : ''} = ${total} against ${o.ac}: ${roll === 20 ? 'critical hit!' : hit ? 'hit.' : 'miss.'}`, 'roll');
    // Shield: asked only when it would turn this hit into a miss.
    if (hit && roll !== 20 && t.reaction && t.slots > 0 && t.spells.some((s) => s.id === 'shield') && !this.incapacitated(t) && total < o.ac + 5) {
      if (yield* this.offer(t, 'shield', `${u.name} hits ${t.name}: ${total} against ${o.ac}`, `Shield adds 5 to Armor Class until your next turn, so this would miss. ${t.slots} spell slot${t.slots === 1 ? '' : 's'} left.`, 'Cast Shield')) {
        t.reaction = false;
        t.slots--;
        this.put(t, 'shield', t, 'srcStart');
        this.log(`${t.name} casts Shield. The attack misses.`, 'good');
        this.emit({ t: 'status', id: t.id, text: 'Shield!', good: true });
        hit = false;
      }
    }
    if (!hit) {
      if (a.mastery === 'graze' && a.mod && a.mod > 0) {
        this.log(`${a.name} still grazes.`, 'plain');
        this.hurt(t, a.mod, u, type);
      } else this.emit({ t: 'status', id: t.id, text: 'miss', good: t.side === 'heroes' });
      return;
    }
    const crit = roll === 20 || closeCrit;
    const x = crit ? 2 : 1;
    let n = 0;
    for (const d of a.damage) if (!d.ifAdvantage || o.net === 1) n += this.sum(d.count * x, d.die) + (extra.offhand ? Math.min(0, d.plus) : d.plus);
    if (this.sneaks(u, a, t, o.net)) {
      u.turn.add('sneak');
      const s = this.sum(x, 6);
      n += s;
      this.log(`Sneak attack adds ${s}.`, 'good');
    }
    this.hurt(t, n, u, type, crit);
    if (t.dead) return;
    if (a.mastery === 'vex' && n > 0) this.put(t, 'vex', u, 'srcEnd');
    if (a.mastery === 'sap') this.put(t, 'sap', u, 'srcStart');
    if (a.mastery === 'slow' && n > 0) this.put(t, 'slow', u, 'srcStart');
    if (a.id === 'guiding_bolt') this.put(t, 'guided', u, 'srcEnd');
    if (a.id === 'ray_of_frost') this.put(t, 'frost', u, 'srcStart');
  }

  // ---------------------------------------------------------------- questions

  *choose(u: Unit, tag: string, prompt: string, detail: string, options: Array<{ id: string; label: string; detail?: string }>): Flow<string> {
    const a = yield { kind: 'choose', side: u.side, actor: u.id, tag, prompt, detail, options };
    return 'id' in a && options.some((o) => o.id === a.id) ? a.id : (options[0]?.id ?? '');
  }
  *offer(u: Unit, tag: string, prompt: string, detail: string, yes: string): Flow<boolean> {
    return (yield* this.choose(u, tag, prompt, detail, [{ id: 'no', label: 'No' }, { id: 'yes', label: yes }])) === 'yes';
  }
  *pick(u: Unit, tag: string, prompt: string, options: TargetOption[], max = 1): Flow<Unit[] | null> {
    if (!options.length) return null;
    const a = yield { kind: 'targets', side: u.side, actor: u.id, tag, prompt, options, min: 1, max: Math.min(max, options.length), cancel: true };
    if (!('targets' in a)) return null;
    const ids = [...new Set(a.targets)].filter((id) => options.some((o) => o.id === id)).slice(0, max);
    return ids.length ? ids.map((id) => this.unit(id)) : null;
  }

  // ---------------------------------------------------------------- spells

  /** The attack a spell makes, if it is an attack spell. */
  spellAttack(u: Unit, s: SpellData): Attack | null {
    const d: Record<string, [number, number, string]> = { fire_bolt: [1, 10, 'fire'], ray_of_frost: [1, 8, 'cold'], guiding_bolt: [4, 6, 'radiant'] };
    const x = d[s.id];
    return x ? { id: s.id, name: s.name, toHit: u.dc - 8, range: s.range, long: s.range, damage: [{ count: x[0], die: x[1], plus: 0, type: x[2] }], text: s.text.join(' '), spell: true } : null;
  }

  /** Squares of a 15-foot cone in each direction. */
  cones(at: Pt): Array<{ at: Pt; cells: Pt[] }> {
    const out: Array<{ at: Pt; cells: Pt[] }> = [];
    const add = (rel: Array<[number, number]>): void => {
      const cells = rel.map(([x, y]) => ({ x: at.x + x, y: at.y + y })).filter((c) => this.grid.inside(c.x, c.y) && this.grid.at(c.x, c.y) !== 'wall' && this.grid.sight(at, 1, c, 1) > 0);
      if (cells.length) out.push({ at: cells[0] as Pt, cells });
    };
    for (const [fx, fy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const)
      for (const lean of [0, -1] as const) {
        const rel: Array<[number, number]> = [];
        for (let d = 1; d <= 3; d++) for (let w = 0; w < d; w++) {
          const side = d === 1 ? 0 : d === 2 ? w + lean : w - 1;
          rel.push([fx * d + fy * side, fy * d + fx * side]);
        }
        add(rel);
      }
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) add([[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [1, 3]].map(([x, y]) => [(x as number) * sx, (y as number) * sy]));
    return out;
  }

  spellAreas(u: Unit, s: SpellData, at: Pt = u.pos): Array<{ at: Pt; cells: Pt[]; hits: Unit[] }> {
    const raw = s.id === 'burning_hands' ? this.cones(at) : this.grid.cubesWithin(at, u.n, 2, s.range);
    return raw
      .map((r) => {
        const set = new Set(r.cells.map((c) => key(c.x, c.y)));
        return { ...r, hits: this.living().filter((x) => x !== u && footprint(x.pos, x.n).some((c) => set.has(key(c.x, c.y))) && !(s.id === 'sleep' && (x.side === u.side || x.hidden || this.has(x, 'asleep')))) };
      })
      .filter((r) => r.hits.some((h) => h.side !== u.side));
  }

  private concentrate(u: Unit, s: SpellData): void {
    this.endConcentration(u, true);
    u.concentration = s.id;
  }

  /** Casts a spell start to finish. False if the player backed out. */
  private *cast(u: Unit, s: SpellData): Flow<boolean> {
    const pay = (): void => {
      if (s.level > 0) {
        u.slots--;
        this.budget.slot = true;
      }
      u.hidden = false;
      this.log(`${u.name} casts ${s.name}.`, 'plain');
    };
    const atk = this.spellAttack(u, s);
    if (atk) {
      const t = (yield* this.pick(u, s.id, `${s.name}: choose a target`, this.legal(u, atk).map((x) => this.attackOption(u, atk, x))))?.[0];
      if (!t) return false;
      const wasHidden = u.hidden;
      pay();
      u.hidden = wasHidden;
      yield* this.strike(u, t, atk, 'ranged');
      return true;
    }
    const friends = [u, ...this.allies(u)].filter((x) => this.gap(u, x) <= s.range && (x === u || this.sight(u, x) > 0));
    const hpNote = (x: Unit): TargetOption => ({ id: x.id, notes: [`${x.hp} of ${x.max} Hit Points`] });
    switch (s.id) {
      case 'sacred_flame': {
        const foes = this.enemies(u).filter((t) => !t.hidden && this.gap(u, t) <= s.range && this.sight(u, t) > 0);
        const t = (yield* this.pick(u, s.id, `${s.name}: choose a target`, foes.map((x) => this.saveOption(x, 'dex', u.dc, '1d8 radiant damage', 'nothing'))))?.[0];
        if (!t) return false;
        pay();
        this.emit({ t: 'strike', id: u.id, targets: [t.id], style: 'magic', color: '#EBE4AD' });
        if (!this.save(t, 'dex', u.dc, s.name)) this.hurt(t, this.sum(1, 8), u, 'radiant');
        return true;
      }
      case 'healing_word':
      case 'cure_wounds': {
        const list = friends.filter((x) => x.hp < x.max);
        const t = (yield* this.pick(u, s.id, `${s.name}: heal whom?`, list.map(hpNote)))?.[0];
        if (!t) return false;
        pay();
        this.heal(t, this.sum(2, s.id === 'cure_wounds' ? 8 : 4) + u.mods.wis);
        return true;
      }
      case 'bless': {
        const got = yield* this.pick(u, s.id, 'Bless: choose up to 3 allies', friends.filter((x) => x.hp > 0).map((x) => ({ id: x.id })), 3);
        if (!got) return false;
        pay();
        this.concentrate(u, s);
        for (const t of got) {
          this.put(t, 'bless', u, 'conc');
          this.emit({ t: 'status', id: t.id, text: 'blessed', good: true });
        }
        return true;
      }
      case 'shield_of_faith': {
        const t = (yield* this.pick(u, s.id, 'Shield of Faith: protect whom?', friends.filter((x) => x.hp > 0).map((x) => ({ id: x.id, notes: [`Armor Class ${this.acOf(x)}`] }))))?.[0];
        if (!t) return false;
        pay();
        this.concentrate(u, s);
        this.put(t, 'shield_of_faith', u, 'conc');
        this.emit({ t: 'status', id: t.id, text: '+2 AC', good: true });
        return true;
      }
      case 'magic_missile': {
        const foes = this.enemies(u).filter((t) => !t.hidden && this.gap(u, t) <= s.range && this.sight(u, t) > 0);
        const got = yield* this.pick(u, s.id, 'Magic Missile: 3 darts, up to 3 targets', foes.map((x) => ({ id: x.id, notes: ['Never misses. 1d4+1 force damage a dart'] })), 3);
        if (!got) return false;
        pay();
        this.emit({ t: 'strike', id: u.id, targets: got.map((t) => t.id), style: 'magic', color: '#C09BCA' });
        got.forEach((t, i) => {
          const darts = Math.floor(3 / got.length) + (i < 3 % got.length ? 1 : 0);
          this.hurt(t, this.sum(darts, 4) + darts, u, 'force');
        });
        return true;
      }
      case 'burning_hands':
      case 'sleep': {
        const list = this.spellAreas(u, s);
        if (!list.length) return false;
        const a = yield { kind: 'area', side: u.side, actor: u.id, tag: s.id, prompt: `${s.name}: choose where`, areas: list.map((x) => ({ at: x.at, cells: x.cells, hits: x.hits.map((h) => h.id) })), cancel: true };
        const spot = 'area' in a ? list[a.area] : undefined;
        if (!spot) return false;
        pay();
        this.emit({ t: 'area', id: u.id, cells: spot.cells, color: s.id === 'sleep' ? '#9656B3' : '#DF8A20' });
        if (s.id === 'burning_hands') {
          const n = this.sum(3, 6);
          for (const t of spot.hits) this.hurt(t, this.save(t, 'dex', u.dc, s.name, this.sight(u, t) === 1 ? 2 : 0) ? Math.floor(n / 2) : n, u, 'fire');
        } else {
          this.concentrate(u, s);
          for (const t of spot.hits)
            if (!this.save(t, 'wis', u.dc, s.name)) {
              this.put(t, 'drowsy', u, 'stays');
              this.endConcentration(t);
              this.emit({ t: 'status', id: t.id, text: 'drowsy', good: false });
            }
        }
        return true;
      }
      default:
        return false;
    }
  }

  saveOption(t: Unit, stat: Stat, dc: number, fail: string, ok: string): TargetOption {
    const f = this.failChance(t, stat, dc);
    return { id: t.id, notes: [`${{ str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }[stat]} save against ${dc}`], odds: [{ label: 'Saves', chance: 1 - f, result: `Saves: ${ok}` }, { label: 'Fails', chance: f, result: `Fails: ${fail}` }] };
  }

  // ---------------------------------------------------------------- the action bar

  private spend(magic = false): void {
    if (!magic && this.budget.surge > 0) this.budget.surge--;
    else this.budget.action--;
  }

  canHide(u: Unit): string | undefined {
    if (u.hidden) return 'Already hidden';
    if (this.enemies(u).some((e) => !this.incapacitated(e) && this.sight(e, u) === 2)) return 'An enemy can see you clearly: get behind cover first';
    return undefined;
  }
  private tryHide(u: Unit): void {
    const total = this.d20(u, 0).roll + u.stealth;
    this.log(`${u.name} tries to hide: ${total} against 15.`, 'roll');
    if (total < 15) return;
    u.hidden = true;
    this.log(`${u.name} vanishes from sight.`, u.side === 'heroes' ? 'good' : 'bad');
    this.emit({ t: 'status', id: u.id, text: 'hidden', good: true });
  }

  actionList(u: Unit): Listed[] {
    const self = this;
    const b = this.budget;
    const out: Listed[] = [];
    const add = (o: { id: string; name: string; use: 'action' | 'magic' | 'bonus' | 'free' | 'move'; text: string[]; why?: string | undefined; run: () => Flow<boolean> } & Partial<Omit<ActionView, 'why'>> & { attack?: Attack }): void => {
      const { use, run, why: whyNot, ...view } = o;
      const spent = use === 'action' ? b.action + b.surge <= 0 : use === 'magic' ? b.action <= 0 : use === 'bonus' ? b.bonus <= 0 : false;
      const why = spent ? (use === 'magic' && b.surge > 0 ? "Action Surge can't cast spells" : 'Already used this turn') : whyNot;
      out.push({
        slot: use === 'bonus' ? 'maneuver' : use === 'free' ? 'free' : use === 'move' ? 'move' : 'main', enabled: !why, ...(why ? { why } : {}), ...view,
        run: function* (): Flow<boolean> {
          const ok = yield* run();
          if (!ok) return false;
          if (use === 'action' || use === 'magic') self.spend(use === 'magic');
          if (use === 'bonus') self.budget.bonus--;
          return true;
        },
      });
    };
    // Weapons
    for (const a of u.attacks) {
      const list = this.legal(u, a);
      add({
        id: a.id, name: u.monster && u.monster.multiattack > 1 ? `${a.name} (${u.monster.multiattack} attacks)` : a.name, use: 'action', attack: a, aim: true, canHit: list.map((t) => t.id), quick: (a.reach ? 60 : 40) + this.average(a), range: a.reach && a.range ? 'Up close or thrown' : a.reach ? 'Next to you' : `${(a.range ?? 0) * 5} feet, ${(a.long ?? 0) * 5} with Disadvantage`,
        text: [a.text], why: list.length ? undefined : 'No target in reach',
        run: function* () {
          const times = u.monster?.multiattack ?? 1;
          for (let i = 0; i < times; i++) {
            if (self.incapacitated(u)) break;
            const again = self.legal(u, a);
            if (!again.length) break;
            const t = (yield* self.pick(u, a.id, `${a.name}: choose a target`, again.map((x) => self.attackOption(u, a, x))))?.[0];
            if (!t) return i > 0;
            yield* self.strike(u, t, a, self.modeFor(u, a, t) ?? 'melee');
          }
          if (a.light) u.turn.add(`light:${a.id}`);
          return true;
        },
      });
    }
    // The Light property: a second weapon for the bonus action, or for free with Nick.
    const swung = u.attacks.find((a) => u.turn.has(`light:${a.id}`));
    const other = swung && u.attacks.find((a) => a.light && a.id !== swung.id);
    if (other && !u.turn.has('offhand')) {
      const nick = other.mastery === 'nick' || swung.mastery === 'nick';
      const list = this.legal(u, other);
      add({
        id: 'offhand', name: `Second blade: ${other.name}`, use: nick ? 'free' : 'bonus', aim: true, canHit: list.map((t) => t.id), quick: 30, text: [`One extra attack with your other light weapon, without your modifier to damage.${nick ? ' Nick makes it part of the attack you already took.' : ''}`], why: list.length ? undefined : 'No target in reach',
        run: function* () {
          const t = (yield* self.pick(u, 'offhand', `${other.name}: choose a target`, list.map((x) => self.attackOption(u, other, x))))?.[0];
          if (!t) return false;
          u.turn.add('offhand');
          yield* self.strike(u, t, other, self.modeFor(u, other, t) ?? 'melee', { offhand: true });
          return true;
        },
      });
    }
    // Spells
    for (const s of u.spells) {
      if (s.time === 'reaction') continue;
      const atk = this.spellAttack(u, s);
      const foes = this.enemies(u).filter((t) => !t.hidden && this.gap(u, t) <= s.range && this.sight(u, t) > 0);
      const area = s.id === 'burning_hands' || s.id === 'sleep';
      const heals = s.id === 'healing_word' || s.id === 'cure_wounds';
      const friend = heals || s.id === 'bless' || s.id === 'shield_of_faith';
      const why = s.level > 0 && u.slots <= 0 ? 'No spell slots left' : s.level > 0 && b.slot ? 'Only one spell slot a turn' : area ? (this.spellAreas(u, s).length ? undefined : 'Nobody in reach') : heals ? ([u, ...this.allies(u)].some((x) => x.hp < x.max && this.gap(u, x) <= s.range && (x === u || this.sight(u, x) > 0)) ? undefined : 'Nobody in reach is hurt') : friend ? undefined : foes.length ? undefined : 'No target in reach';
      add({
        id: s.id, name: s.name, use: s.time === 'bonus' ? 'bonus' : 'magic', aim: true, ...(s.level ? { cost: '1 spell slot' } : {}), range: s.range <= 1 ? 'Touch' : `${s.range * 5} feet`, canHit: friend || area ? [] : foes.map((t) => t.id),
        ...(atk ? { attack: atk } : {}), ...(s.level === 0 ? { quick: 45 + (atk ? this.average(atk) : 4) } : {}), text: [...s.text, ...(s.concentration ? [`Needs concentration.${u.concentration ? ` This would end ${must(SPELLS, u.concentration).name}.` : ''}`] : [])], why,
        run: () => self.cast(u, s),
      });
    }
    // Class and species features
    const uses = (id: string): number => u.uses[id] ?? 0;
    const spendUse = (id: string): void => {
      u.uses[id] = uses(id) - 1;
    };
    if (this.feature(u, 'divine_spark'))
      for (const harm of [false, true]) {
        const list = harm ? this.enemies(u).filter((t) => !t.hidden && this.gap(u, t) <= 6 && this.sight(u, t) > 0) : this.allies(u).filter((t) => t.hp < t.max && this.gap(u, t) <= 6 && this.sight(u, t) > 0);
        add({
          id: harm ? 'spark_harm' : 'spark_heal', name: `Divine Spark: ${harm ? 'harm' : 'heal'}`, use: 'magic', aim: true, cost: `${uses('divine_spark')} left`, range: '30 feet', canHit: harm ? list.map((t) => t.id) : [], text: [FEATURES['divine_spark']?.text ?? ''], why: uses('divine_spark') <= 0 ? 'None left' : list.length ? undefined : harm ? 'No target in reach' : 'Nobody in reach is hurt',
          run: function* () {
            const t = (yield* self.pick(u, harm ? 'spark_harm' : 'spark_heal', harm ? 'Divine Spark: harm whom?' : 'Divine Spark: heal whom?', list.map((x) => (harm ? self.saveOption(x, 'con', u.dc, `1d8${signed(u.mods.wis)} radiant damage`, 'half of it') : { id: x.id, notes: [`${x.hp} of ${x.max} Hit Points`] }))))?.[0];
            if (!t) return false;
            spendUse('divine_spark');
            u.hidden = false;
            self.log(`${u.name} calls down a divine spark.`, 'plain');
            const n = self.sum(1, 8) + u.mods.wis;
            if (harm) {
              self.emit({ t: 'strike', id: u.id, targets: [t.id], style: 'magic', color: '#EBE4AD' });
              self.hurt(t, self.save(t, 'con', u.dc, 'Divine Spark') ? Math.floor(n / 2) : n, u, 'radiant');
            } else self.heal(t, n);
            return true;
          },
        });
      }
    const simple = (id: string, use: 'action' | 'bonus' | 'free' | 'move', name: string, text: string, why: string | undefined, act: () => void, more: Partial<ActionView> = {}): void =>
      add({
        id, name, use, text: [text], why, ...more,
        // eslint-disable-next-line require-yield
        run: function* () {
          act();
          return true;
        },
      });
    const dash = (): void => {
      self.budget.move += self.speed(u);
      self.log(`${u.name} dashes.`, 'plain');
    };
    const disengage = (): void => {
      self.put(u, 'disengaged', u, 'selfTurn');
      self.log(`${u.name} disengages.`, 'plain');
    };
    if (this.feature(u, 'second_wind'))
      simple('second_wind', 'bonus', 'Second Wind', FEATURES['second_wind']?.text ?? '', uses('second_wind') <= 0 ? 'None left' : u.hp >= u.max ? 'Not hurt' : undefined, () => {
        spendUse('second_wind');
        self.heal(u, self.sum(1, 10) + (u.hero?.level ?? 1));
      }, { cost: `${uses('second_wind')} left` });
    if (this.feature(u, 'action_surge'))
      simple('action_surge', 'free', 'Action Surge', FEATURES['action_surge']?.text ?? '', uses('action_surge') <= 0 ? 'Already used this fight' : undefined, () => {
        spendUse('action_surge');
        self.budget.surge++;
        self.log(`${u.name} surges: one more action.`, 'good');
      });
    if (this.feature(u, 'adrenaline_rush'))
      simple('adrenaline_rush', 'bonus', 'Adrenaline Rush', FEATURES['adrenaline_rush']?.text ?? '', uses('adrenaline_rush') <= 0 ? 'None left' : undefined, () => {
        spendUse('adrenaline_rush');
        dash();
        u.temp = Math.max(u.temp, u.prof);
        self.emit({ t: 'heal', id: u.id, n: 0, hp: u.hp, temp: u.temp });
      }, { cost: `${uses('adrenaline_rush')} left` });
    const quickFeet = this.feature(u, 'cunning_action') || !!u.monster?.traits.some((t) => t.name === 'Nimble Escape');
    const near = this.enemies(u).filter((e) => this.gap(u, e) <= 1);
    if (this.feature(u, 'cunning_action')) simple('bonus_dash', 'bonus', 'Cunning Dash', 'Double your movement this turn, as a bonus action.', this.speed(u) <= 0 ? "You can't move" : undefined, dash);
    if (quickFeet) {
      simple('bonus_disengage', 'bonus', 'Cunning Disengage', 'Move without drawing Opportunity Attacks this turn, as a bonus action.', this.has(u, 'disengaged') ? 'Already done' : undefined, disengage);
      simple('bonus_hide', 'bonus', 'Cunning Hide', 'Try to hide (15 or more on a Stealth roll). While hidden you can’t be targeted, and your next attack has Advantage.', this.canHide(u), () => self.tryHide(u));
    }
    // Everybody's basics
    const basic = { tags: ['basic'] };
    if (this.has(u, 'prone')) {
      const cost = Math.floor(this.speed(u) / 2);
      simple('stand_up', 'move', 'Stand Up', `Costs half your movement (${cost} squares).`, this.speed(u) <= 0 ? "You can't move" : b.move < cost ? 'Not enough movement left' : undefined, () => {
        self.budget.move -= cost;
        self.drop(u, 'prone');
        self.log(`${u.name} stands up.`, 'plain');
        self.emit({ t: 'status', id: u.id, text: 'up', good: true });
      });
    }
    simple('dash', 'action', 'Dash', 'Double your movement this turn.', this.speed(u) <= 0 ? "You can't move" : undefined, dash, basic);
    simple('disengage', 'action', 'Disengage', 'Move without drawing Opportunity Attacks this turn.', this.has(u, 'disengaged') ? 'Already done' : undefined, disengage, basic);
    simple('dodge', 'action', 'Dodge', 'Until your next turn, attacks against you have Disadvantage and you have Advantage on Dexterity saves.', undefined, () => {
      self.put(u, 'dodge', u, 'srcStart');
      self.log(`${u.name} dodges.`, 'plain');
    }, basic);
    simple('hide', 'action', 'Hide', 'Try to hide (15 or more on a Stealth roll). While hidden you can’t be targeted, and your next attack has Advantage.', this.canHide(u), () => self.tryHide(u), basic);
    if (u.side === 'heroes') {
      add({
        id: 'help', name: 'Help', use: 'action', aim: true, tags: ['basic'], text: ['Distract an enemy next to you. The next attack against it by one of your allies has Advantage.'], why: near.length ? undefined : 'No enemy next to you',
        run: function* () {
          const t = (yield* self.pick(u, 'help', 'Distract whom?', near.map((x) => ({ id: x.id }))))?.[0];
          if (!t) return false;
          self.put(t, 'helped', u, 'srcStart');
          self.log(`${u.name} distracts ${t.name}.`, 'good');
          return true;
        },
      });
      const downed = this.allies(u).filter((x) => x.hp <= 0 && !x.stable && this.gap(u, x) <= 1);
      if (downed.length)
        add({
          id: 'stabilize', name: 'Stabilize', use: 'action', aim: true, tags: ['basic'], text: ['Wisdom check, 10 or more: an ally at 0 Hit Points next to you stops dying.'],
          run: function* () {
            const t = (yield* self.pick(u, 'stabilize', 'Stabilize whom?', downed.map((x) => ({ id: x.id }))))?.[0];
            if (!t) return false;
            const n = self.d20(u, 0).roll + u.mods.wis;
            self.log(`${u.name} tends to ${t.name}: ${n} against 10.`, 'roll');
            if (n >= 10) {
              t.stable = true;
              t.deathOk = 0;
              t.deathBad = 0;
              self.log(`${t.name} is stable.`, 'good');
            }
            return true;
          },
        });
      const dc = 8 + u.mods.str + u.prof;
      add({
        id: 'shove', name: 'Shove', use: 'action', aim: true, tags: ['basic'], text: [`An enemy next to you saves (Strength or Dexterity, against ${dc}) or you push it 5 feet or knock it prone.`], why: near.length ? undefined : 'No enemy next to you',
        run: function* () {
          const best = (x: Unit): Stat => (x.saves.str >= x.saves.dex ? 'str' : 'dex');
          const t = (yield* self.pick(u, 'shove', 'Shove whom?', near.map((x) => self.saveOption(x, best(x), dc, 'pushed or prone', 'nothing'))))?.[0];
          if (!t) return false;
          const how = yield* self.choose(u, 'shove_how', `Shove ${t.name}`, '', [{ id: 'prone', label: 'Knock it prone' }, { id: 'push', label: 'Push it 5 feet' }]);
          u.hidden = false;
          if (self.save(t, best(t), dc, 'the shove')) return true;
          if (how === 'push') self.shove(u, t, 1);
          else {
            self.put(t, 'prone', u, 'stays');
            self.emit({ t: 'status', id: t.id, text: 'prone', good: false });
          }
          return true;
        },
      });
    }
    return out;
  }

  private *turnLoop(u: Unit): Flow {
    for (let guard = 0; guard < 60; guard++) {
      if (u.dead || this.incapacitated(u) || this.over()) return;
      const b = this.budget;
      const list = this.actionList(u);
      const moves = this.moves(u);
      if (!moves.length && !list.some((a) => a.enabled && a.slot !== 'free')) return;
      const d: Decision = {
        kind: 'turn', side: u.side, actor: u.id, tag: 'turn', prompt: `${u.name}'s turn`, actions: list.map(({ run: _r, attack: _a, ...v }) => v), moves, moveLeft: b.move,
        budget: [{ label: `Move ${Math.max(0, b.move)}`, left: b.move > 0 }, { label: 'Bonus', left: b.bonus > 0 }, { label: b.surge > 0 ? 'Action (surge)' : 'Action', left: b.action + b.surge > 0 }],
      };
      const a = yield d;
      if ('end' in a) return;
      if ('move' in a) {
        const m = moves.find((x) => x.x === a.move.x && x.y === a.move.y);
        if (m) yield* this.walk(u, m);
      } else if ('action' in a) {
        const act = list.find((x) => x.id === a.action);
        if (act?.enabled) yield* act.run();
      }
    }
  }

  // ---------------------------------------------------------------- tactics and view

  decide(d: Decision): Answer {
    return this.tactics.decide(d);
  }
  hint(d: Decision): Answer {
    return new Tactics(this).decide(d);
  }

  quickPlan(enemy: string): QuickPlan | null {
    const u = this.current;
    const t = this.units.find((x) => x.id === enemy);
    if (!u || !t || t.dead || t.hidden || t.side === u.side) return null;
    const list = this.actionList(u).filter((a) => a.quick !== undefined).sort((a, b) => (b.quick as number) - (a.quick as number));
    const option = (a: Listed, at?: Pt): TargetOption => (a.attack ? this.attackOption(u, a.attack, t, at) : a.id === 'sacred_flame' ? this.saveOption(t, 'dex', u.dc, '1d8 radiant damage', 'nothing') : { id: t.id });
    // Attacks from here, best expected damage first; then a walk into reach.
    const here = list.filter((a) => a.enabled && a.canHit?.includes(t.id));
    const worth = (a: Listed): number => (a.attack ? this.odds(u, a.attack, t).hit * this.average(a.attack) : a.id === 'sacred_flame' ? this.failChance(t, 'dex', u.dc) * 4.5 : 0);
    const best = here.sort((a, b) => worth(b) - worth(a))[0];
    if (best) return { action: best.id, name: best.name, target: option(best) };
    const moves = this.moves(u);
    for (const a of list) {
      if (!a.attack || (a.why && a.why !== 'No target in reach')) continue;
      let spot: { m: MoveOption; s: number } | null = null;
      for (const m of moves) {
        if (!this.modeFor(u, a.attack, t, m) || this.sight(u, t, m) === 0) continue;
        const s = m.cost - 12 * this.odds(u, a.attack, t, m).hit + (m.warn ? 50 : 0);
        if (!spot || s < spot.s) spot = { m, s };
      }
      if (spot) return { action: a.id, name: a.name, move: spot.m, target: option(a, spot.m) };
    }
    return null;
  }

  view(): BattleView {
    const i = this.current ? this.order.indexOf(this.current) : -1;
    const next = [...this.order.slice(i + 1), ...this.order.slice(0, Math.max(0, i))].filter((u) => !u.dead);
    return {
      round: this.round,
      terrain: Array.from({ length: this.grid.h }, (_, y) => Array.from({ length: this.grid.w }, (_, x) => this.grid.at(x, y))),
      units: this.units.map((u) => this.unitView(u)),
      zones: [],
      counters: next[0] ? [{ name: 'Next up:', value: next[0].name, text: `Turn order: ${next.map((u) => u.name).join(', ')}` }] : [],
    };
  }

  private unitView(u: Unit): UnitView {
    const statuses: StatusView[] = u.effects.filter((e) => !(e.id === 'prone' && u.hp <= 0)).map((e) => ({ name: EFFECTS[e.id].name, text: EFFECTS[e.id].text(), ...(EFFECTS[e.id].good ? { good: true } : {}) }));
    if (u.hp <= 0 && !u.dead) statuses.unshift(u.stable ? { name: 'Stable', text: 'Down, but no longer dying. Any healing wakes them.' } : { name: 'Dying', text: `Rolls to live at the start of each turn: ${u.deathOk} successes, ${u.deathBad} failures. Three of either decides it. Any healing wakes them.` });
    if (u.hidden) statuses.push({ name: 'Hidden', text: "Can't be targeted. The next attack has Advantage.", good: true });
    if (u.concentration) statuses.push({ name: `Holding ${must(SPELLS, u.concentration).name}`, text: 'Concentrating. Damage can break it.', good: true });
    const m = u.mods;
    const counters = u.hero
      ? [
          { name: 'AC', value: String(this.acOf(u)), text: 'Armor Class: what an attack roll has to reach.' },
          ...(u.maxSlots ? [{ name: 'Slots', value: String(u.slots), text: 'Spell slots left. Only one can be used each turn.' }] : []),
        ]
      : [];
    return {
      id: u.id, name: u.name, side: u.side, title: u.title, sprite: u.sprite, x: u.pos.x, y: u.pos.y, size: u.n, hp: u.hp, maxHp: u.max, temp: u.temp,
      ...(u.hp <= 0 ? { state: 'dying' } : u.hp <= u.max / 2 ? { state: 'winded' } : {}),
      dead: u.dead, acted: u.acted, isTurn: this.current === u, statuses, counters,
      facts: [
        { label: 'Hit Points', value: `${u.hp} of ${u.max}${u.temp ? ` + ${u.temp} temporary` : ''}` },
        { label: 'Armor Class', value: String(this.acOf(u)) },
        { label: 'Speed', value: `${this.speed(u) * 5} feet (${this.speed(u)} squares)` },
        { label: 'Str, Dex, Con, Int, Wis, Cha', value: [m.str, m.dex, m.con, m.int, m.wis, m.cha].map(signed).join('  ') },
        ...(u.spells.length ? [{ label: 'Spell save', value: String(u.dc) }] : []),
      ],
      traits: [...u.attacks.map((a) => ({ name: a.name, text: a.text })), ...(u.hero ? u.hero.features.map((f) => FEATURES[f] ?? { name: f, text: '' }) : (u.monster?.traits ?? []))],
    };
  }
}
export type { CellOption };
