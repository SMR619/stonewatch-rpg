/**
 * Draw Steel combat. Rules follow Draw Steel: Heroes, chapters 1, 5 and 10, and Draw Steel: Monsters.
 * Everything here is plain logic: no drawing, no timers, and every random number comes from one
 * seeded roller, so any fight can be replayed exactly.
 */
import type {
  ActionView,
  Answer,
  BattleResult,
  BattleView,
  BoostOption,
  CellOption,
  ChoiceOption,
  Decision,
  ExtraOption,
  Flow,
  GameEvent,
  MoveOption,
  QuickPlan,
  Side,
  StatusView,
  TargetOption,
  Tone,
  UnitView,
  ZoneView,
} from '../../core/decisions';
import { DIRS, Grid, footprint, gap, key, parseMap, reachable, type Pt } from '../../core/grid';
import type { Rng } from '../../core/rng';
import type { BattleSim } from '../../core/runner';
import { ABILITIES, CONDITION_TEXT, MONSTERS, must } from './data';
import { SCRIPTS } from './scripts';
import { Tactics } from './tactics';
import type { Ability, ActionType, Char, Potency, TierPart } from './types';
import { CHAR_NAMES } from './types';
import { kitDamage, kitDistance, makeFoe, makeHero, type Effect, type EffectId, type Squad, type Unit } from './unit';

export interface FoeGroup {
  id: string;
  /** Each entry is one creature, or a squad of minions with an optional captain that acts with it. */
  members: Array<{ monster: string; at: [number, number] } | { squad: string; label: string; at: Array<[number, number]>; captain?: { monster: string; at: [number, number] } }>;
  /** Only used when the party has at least this many heroes. */
  minParty?: number;
}

export interface Encounter {
  id: string;
  name: string;
  intro: string;
  map: string[];
  legend: Record<string, 'floor' | 'wall' | 'low' | 'difficult' | 'hazard'>;
  /** What each map letter looks like. */
  look: Record<string, string>;
  theme: string;
  heroStarts: Array<[number, number]>;
  groups: FoeGroup[];
}

export interface DrawSteelSetup {
  encounter: Encounter;
  heroes: string[];
  victories?: number;
  /** Extra heroes' worth of enemies: 0 is the book's standard fight, 2 is its hard one. */
  threat?: number;
}

export type Mode = 'melee' | 'ranged' | 'area' | 'self';

export interface Swing {
  edges: string[];
  banes: string[];
  net: -2 | -1 | 0 | 1 | 2;
}

export interface UseOptions {
  /** Granted by another ability: no cost, doesn't use this turn's actions. */
  free?: boolean;
  extraEdge?: string;
  only?: string[]; // legal targets
  prompt?: string;
  /** Extra damage from moving first, and so on. */
  bonus?: number;
}

export interface Cast {
  u: Unit;
  ab: Ability;
  opts: UseOptions;
  targets: Unit[];
  cells?: Pt[];
  mode: Map<string, Mode>;
  natural: number;
  total: number;
  tier: Map<string, 1 | 2 | 3>;
  dealt: Map<string, number>;
  /** Potency change per target, from Parry and similar. */
  pot: Map<string, number>;
  boosts: Record<string, number>;
  /** Extra rolled damage per target, set by scripts. */
  extra: Map<string, number>;
  damageType?: string;
  cost: number;
  notes: Record<string, unknown>;
}

interface Budget {
  main: number;
  maneuver: number;
  move: number;
  /** Squares left in the move that is under way. */
  left: number;
  moved: boolean;
  didMain: boolean;
  tokenUsed: boolean;
  dazedDone: boolean;
}

export interface Zone {
  id: string;
  name: string;
  owner: string;
  cells: Set<number>;
  hurts: Side;
  difficult: boolean;
  perSquare?: { n: number; type: string };
  color: string;
  text: string;
}

const net = (e: number, b: number): Swing['net'] => (Math.min(2, e) - Math.min(2, b)) as Swing['net'];
export const TYPE_COLORS: Record<string, string> = {
  fire: '#DFA620',
  holy: '#E8CD5E',
  corruption: '#9656B3',
  poison: '#44983E',
  psychic: '#C09BCA',
  lightning: '#94ABD1',
  cold: '#94ABD1',
  acid: '#70B872',
  sonic: '#B0B0C0',
};

export class DrawSteelBattle implements BattleSim {
  readonly grid: Grid;
  readonly units: Unit[] = [];
  readonly squads = new Map<string, Squad>();
  readonly zones: Zone[] = [];
  readonly groups: Array<{ id: string; order: string[] }> = [];
  round = 0;
  malice = 0;
  tokens: number;
  current: Unit | null = null;
  budget: Budget = this.freshBudget();
  private events: GameEvent[] = [];
  private depth = 0;
  readonly tactics: Tactics;

  constructor(
    readonly setup: DrawSteelSetup,
    readonly rng: Rng,
  ) {
    const enc = setup.encounter;
    this.grid = new Grid(parseMap(enc.map, enc.legend));
    this.tokens = setup.heroes.length;
    setup.heroes.forEach((id, i) => {
      const s = enc.heroStarts[i];
      if (!s) throw new Error('The map has no starting square for this many heroes');
      this.units.push(makeHero(id, { x: s[0], y: s[1] }, setup.victories ?? 0));
    });
    const used = new Map<string, number>();
    const label = (name: string): string => {
      const n = (used.get(name) ?? 0) + 1;
      used.set(name, n);
      return `${name} ${n}`;
    };
    let k = 0;
    for (const g of enc.groups) {
      if ((g.minParty ?? 0) > setup.heroes.length + (setup.threat ?? 0)) continue;
      const order: string[] = [];
      for (const m of g.members) {
        if ('monster' in m) {
          const id = `foe${++k}`;
          this.units.push(makeFoe(id, m.monster, label(must(MONSTERS, m.monster, 'monster').name), { x: m.at[0], y: m.at[1] }, g.id));
          order.push(id);
        } else {
          const data = must(MONSTERS, m.squad, 'monster');
          const sid = `squad${++k}`;
          const squad: Squad = { id: sid, label: m.label, per: data.stamina, max: data.stamina * m.at.length, pool: data.stamina * m.at.length };
          this.squads.set(sid, squad);
          for (const p of m.at) this.units.push(makeFoe(`foe${++k}`, m.squad, label(data.name), { x: p[0], y: p[1] }, g.id, sid));
          order.push(sid);
          if (m.captain) {
            const id = `foe${++k}`;
            this.units.push(makeFoe(id, m.captain.monster, label(must(MONSTERS, m.captain.monster, 'monster').name), { x: m.captain.at[0], y: m.captain.at[1] }, g.id));
            squad.captain = id;
            order.push(id);
          }
        }
      }
      this.groups.push({ id: g.id, order });
    }
    // Revitalizing Ritual: the conduit's rite before the fight gives one hero a better recovery value.
    const front = this.units.find((u) => u.id === 'fury') ?? this.units.find((u) => u.id === 'tactician');
    if (front && this.units.some((u) => u.id === 'conduit')) front.recoveryValue += 1;
    for (const u of this.units) {
      if (!footprint(u.pos, u.n).every((c) => !this.grid.solid(c.x, c.y))) throw new Error(`${u.name} starts inside a wall`);
      if (this.at(u.pos, u.id)) throw new Error(`${u.name} starts on top of another creature`);
    }
    this.tactics = new Tactics(this);
  }

  // ---------------------------------------------------------------- basics

  private freshBudget(): Budget {
    return { main: 1, maneuver: 1, move: 1, left: 0, moved: false, didMain: false, tokenUsed: false, dazedDone: false };
  }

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
  enemies(u: Unit): Unit[] {
    return this.units.filter((x) => !x.dead && x.side !== u.side);
  }
  allies(u: Unit): Unit[] {
    return this.units.filter((x) => !x.dead && x.side === u.side && x !== u);
  }
  at(p: Pt, except?: string): Unit | undefined {
    return this.units.find((u) => !u.dead && u.id !== except && p.x >= u.pos.x && p.x < u.pos.x + u.n && p.y >= u.pos.y && p.y < u.pos.y + u.n);
  }
  gap(a: Unit, b: Unit, at: Pt = a.pos): number {
    return gap(at, a.n, b.pos, b.n);
  }
  sight(a: Unit, b: Unit, at: Pt = a.pos): 0 | 1 | 2 {
    return this.grid.sight(at, a.n, b.pos, b.n);
  }
  has(u: Unit, id: EffectId): Effect | undefined {
    if (id === 'bleeding' && this.dying(u)) return u.effects.find((e) => e.id === 'bleeding') ?? { id: 'bleeding', ends: 'stays' };
    return u.effects.find((e) => e.id === id);
  }
  feature(u: Unit, id: string): boolean {
    return u.hero?.features.some((f) => f.id === id) ?? false;
  }
  trait(u: Unit, name: string): boolean {
    return u.monster?.traits.some((t) => t.name === name) ?? false;
  }
  winded(u: Unit): boolean {
    return !u.squad && u.stamina <= Math.floor(u.max / 2);
  }
  dying(u: Unit): boolean {
    return u.side === 'heroes' && !u.dead && u.stamina <= 0;
  }
  highest(u: Unit): number {
    return Math.max(...Object.values(u.chars));
  }
  /** The score a hero's class uses for potencies. */
  potencyScore(u: Unit): number {
    if (u.monster) return this.highest(u);
    const by: Record<string, Char> = { censor: 'P', conduit: 'I', elementalist: 'R', fury: 'M', shadow: 'A', tactician: 'R' };
    return u.chars[by[u.hero?.classId ?? ''] ?? 'M'];
  }
  canTrigger(u: Unit): boolean {
    return !u.dead && !this.has(u, 'dazed');
  }

  speed(u: Unit): number {
    let s = u.baseSpeed + u.effects.filter((e) => e.id === 'speed_bonus').reduce((a, e) => a + (e.n ?? 0), 0);
    if (this.has(u, 'grabbed') || this.has(u, 'restrained')) return 0;
    if (this.has(u, 'slowed')) s = Math.min(s, this.feature(u, 'perseverance') ? 3 : 2);
    const held = this.grabbing(u);
    if (held && u.sizeRank <= held.sizeRank) s = Math.floor(s / 2);
    return s;
  }
  /** The creature this one is holding. */
  grabbing(u: Unit): Unit | undefined {
    return this.units.find((x) => !x.dead && x.effects.some((e) => e.id === 'grabbed' && e.src === u.id));
  }

  // ---------------------------------------------------------------- the fight

  *run(): Flow<BattleResult> {
    this.log(this.setup.encounter.intro, 'info');
    // Who goes first: a d10, 6 or higher means the players decide. The players always want to go first.
    const d = this.rng.die(10);
    const first: Side = d >= 6 ? 'heroes' : 'foes';
    this.log(`Who goes first: d10 = ${d}. ${first === 'heroes' ? 'The heroes choose, and go first.' : 'The enemy goes first.'}`, 'roll');
    for (;;) {
      this.round++;
      if (this.round > 40) return { winner: 'draw', rounds: this.round - 1 };
      this.emit({ t: 'round', n: this.round });
      this.log(`Round ${this.round}`, 'big');
      this.malice += this.living('heroes').length + this.round + (this.round === 1 ? (this.setup.victories ?? 0) : 0);
      for (const u of this.units) {
        u.acted = false;
        u.triggerUsed = false;
        u.round.clear();
        u.effects = u.effects.filter((e) => e.ends !== 'round');
      }
      // A squad that lost its captain can pick a new one at the start of a round; our squads don't.
      let side: Side = first;
      for (;;) {
        const heroes = this.living('heroes').filter((u) => !u.acted);
        const groups = this.groups.filter((g) => g.order.some((id) => this.groupMemberReady(id)));
        if (!heroes.length && !groups.length) break;
        if (side === 'heroes' && !heroes.length) side = 'foes';
        if (side === 'foes' && !groups.length) side = 'heroes';
        if (side === 'heroes') {
          let next = heroes[0] as Unit;
          if (heroes.length > 1) {
            const a = yield { kind: 'pickActor', side: 'heroes', actor: next.id, tag: 'next_hero', prompt: 'Who acts next?', options: heroes.map((h) => h.id) };
            if ('id' in a) next = heroes.find((h) => h.id === a.id) ?? next;
          }
          yield* this.heroTurn(next);
        } else {
          let g = groups[0] as { id: string; order: string[] };
          if (groups.length > 1) {
            const a = yield { kind: 'pickActor', side: 'foes', actor: '', tag: 'next_group', prompt: 'Which group acts?', options: groups.map((x) => x.id) };
            if ('id' in a) g = groups.find((x) => x.id === a.id) ?? g;
          }
          for (const id of g.order) {
            if (this.over()) break;
            if (this.squads.has(id)) yield* this.squadTurn(id);
            else if (!this.unit(id).dead && !this.unit(id).acted) yield* this.foeTurn(this.unit(id));
          }
        }
        const end = this.over();
        if (end) {
          this.log(end === 'heroes' ? `Victory in round ${this.round}.` : 'The heroes have fallen.', 'big');
          return { winner: end, rounds: this.round };
        }
        side = side === 'heroes' ? 'foes' : 'heroes';
      }
    }
  }

  private groupMemberReady(id: string): boolean {
    if (this.squads.has(id)) return this.units.some((u) => u.squad === id && !u.dead && !u.acted);
    const u = this.unit(id);
    return !u.dead && !u.acted;
  }

  over(): Side | null {
    if (!this.living('foes').length) return 'heroes';
    if (!this.living('heroes').length) return 'foes';
    return null;
  }

  // ---------------------------------------------------------------- turns

  private *startTurn(u: Unit): Flow {
    this.current = u;
    this.budget = this.freshBudget();
    this.emit({ t: 'turn', id: u.id });
    for (const x of this.units) {
      x.turn.clear();
      x.damageThisTurn = 0;
      x.effects = x.effects.filter((e) => !(e.ends === 'srcStart' && e.src === u.id));
    }
    for (let i = this.zones.length - 1; i >= 0; i--) if (this.zones[i]?.owner === u.id) this.zones.splice(i, 1);
  }

  private *endTurn(u: Unit): Flow {
    if (!u.dead) {
      u.effects = u.effects.filter((e) => e.ends !== 'eot' && e.ends !== 'turn');
      for (const e of [...u.effects].filter((x) => x.ends === 'save')) yield* this.save(u, e);
    }
    u.acted = true;
    u.growth = 0;
    u.hurtBy.clear();
    this.current = null;
  }

  *save(u: Unit, e: Effect): Flow {
    if (!u.effects.includes(e)) return;
    const bonus = this.feature(u, 'bastion_ward') ? 1 : 0;
    const need = this.feature(u, 'otherworldly_grace') || this.feature(u, 'impressive_horns') ? 5 : 6;
    const d = this.rng.die(10);
    let ok = d + bonus >= need;
    this.log(`${u.name} saves against ${this.effectName(e)}: ${d}${bonus ? `+${bonus}` : ''}, ${ok ? 'shaken off' : 'not yet'}.`, ok ? 'good' : 'plain');
    if (!ok && u.side === 'heroes' && this.tokens > 0 && !this.budget.tokenUsed) {
      const a = yield {
        kind: 'choose',
        side: 'heroes',
        actor: u.id,
        tag: 'token_save',
        prompt: `${u.name} failed to shake off ${this.effectName(e)}`,
        detail: `The party has ${this.tokens} hero token${this.tokens === 1 ? '' : 's'}.`,
        options: [
          { id: 'no', label: 'Leave it' },
          { id: 'yes', label: 'Spend a hero token', detail: 'Succeed instead' },
        ],
      };
      if ('id' in a && a.id === 'yes') {
        this.tokens--;
        this.budget.tokenUsed = true;
        ok = true;
        this.log(`A hero token ends ${this.effectName(e)} on ${u.name}.`, 'good');
      }
    }
    if (ok) this.drop(u, e);
  }

  private *heroTurn(u: Unit): Flow {
    yield* this.startTurn(u);
    this.log(`${u.name} acts.`, 'big');
    yield* this.gainAtStart(u);
    if (!u.dead) yield* this.turnLoop(u);
    yield* this.endTurn(u);
    if (this.over()) return;
    // Hesitation Is Weakness: the shadow can act right after another hero.
    const s = this.living('heroes').find((x) => x !== u && !x.acted && x.abilities.some((a) => a.id === 'hesitation_is_weakness'));
    if (s && s.resource >= 1 && !u.turn.has('hesitated') && this.canTrigger(s) && this.groups.some((g) => g.order.some((id) => this.groupMemberReady(id)))) {
      const yes = yield* this.offer(s, 'hesitation', `${s.name}: act right now?`, 'Hesitation Is Weakness: take your turn straight after this one, before the enemy does.', 'Act now', '1 insight');
      if (yes) {
        s.resource--;
        s.turn.add('hesitated');
        yield* this.heroTurn(s);
      }
    }
  }

  // ---------------------------------------------------------------- questions

  *choose(u: Unit, tag: string, prompt: string, detail: string, options: ChoiceOption[]): Flow<string> {
    const a = yield { kind: 'choose', side: u.side, actor: u.id, tag, prompt, detail, options };
    return 'id' in a && options.some((o) => o.id === a.id) ? a.id : (options[0]?.id ?? '');
  }

  *offer(u: Unit, tag: string, prompt: string, detail: string, yes: string, yesDetail?: string): Flow<boolean> {
    const r = yield* this.choose(u, tag, prompt, detail, [
      { id: 'no', label: 'No' },
      { id: 'yes', label: yes, ...(yesDetail ? { detail: yesDetail } : {}) },
    ]);
    return r === 'yes';
  }

  *pickUnits(u: Unit, tag: string, prompt: string, options: TargetOption[], min: number, max: number, cancel: boolean): Flow<Unit[] | null> {
    if (!options.length) return cancel ? null : [];
    const a = yield { kind: 'targets', side: u.side, actor: u.id, tag, prompt, options, min: Math.min(min, options.length), max: Math.min(max, options.length), cancel };
    if ('targets' in a) {
      const ids = [...new Set(a.targets)].filter((id) => options.some((o) => o.id === id)).slice(0, max);
      if (ids.length >= Math.min(min, options.length)) return ids.map((id) => this.unit(id));
    }
    return cancel || min === 0 ? null : [this.unit((options[0] as TargetOption).id)];
  }

  *pickCell(u: Unit, tag: string, prompt: string, cells: CellOption[], o: { cancel?: boolean; skip?: boolean; extras?: ExtraOption[]; from?: string } = {}): Flow<CellOption | 'skip' | 'cancel' | { extra: string }> {
    if (!cells.length && !o.extras?.length) return o.cancel ? 'cancel' : 'skip';
    const a = yield {
      kind: 'cell',
      side: u.side,
      actor: u.id,
      tag,
      prompt,
      cells,
      cancel: !!o.cancel,
      skip: !!o.skip,
      ...(o.extras?.length ? { extras: o.extras } : {}),
      ...(o.from ? { from: o.from } : {}),
    };
    if ('cell' in a) {
      const c = cells.find((x) => x.x === a.cell.x && x.y === a.cell.y);
      if (c) return c;
    }
    if ('id' in a && o.extras?.some((e) => e.id === a.id)) return { extra: a.id };
    if ('cancel' in a && o.cancel) return 'cancel';
    return o.skip ? 'skip' : o.cancel ? 'cancel' : (cells[0] ?? 'skip');
  }

  effectName(e: Effect): string {
    const names: Partial<Record<EffectId, string>> = {
      cant_stand: 'being pinned down',
      damage_weakness: 'damage weakness',
      violence: 'Violence Will Not Aid Thee',
      bane_next_roll: 'a bane on the next roll',
      bane_next_strike: 'a bane on the next strike',
    };
    return names[e.id] ?? e.id.replace(/_/g, ' ');
  }

  // ---------------------------------------------------------------- effects

  drop(u: Unit, e: Effect): void {
    u.effects = u.effects.filter((x) => x !== e);
    if ((CONDITION_TEXT.has(e.id) && !this.has(u, e.id)) || e.id === 'cant_stand') this.emit({ t: 'status', id: u.id, text: `${this.effectName(e)} ends`, good: true });
  }

  /** Puts a lasting effect on a creature. The same effect never stacks; the longer one wins. */
  put(u: Unit, e: Effect): boolean {
    if (u.dead) return false;
    if (e.id === 'frightened' && this.feature(u, 'fearless')) {
      this.log(`${u.name} is fearless.`, 'good');
      return false;
    }
    const replace = e.id === 'frightened' || e.id === 'taunted';
    const old = u.effects.find((x) => x.id === e.id);
    if (e.id === 'grabbed' && old) return false;
    if (old && !replace) {
      const rank = { turn: 0, round: 1, eot: 2, srcStart: 2, save: 3, stays: 4 } as const;
      if (e.id === 'damage_weakness' && (e.n ?? 0) > (old.n ?? 0)) u.effects = u.effects.filter((x) => x !== old);
      else if (rank[old.ends] >= rank[e.ends]) return true;
      else u.effects = u.effects.filter((x) => x !== old);
    } else if (old) u.effects = u.effects.filter((x) => x !== old);
    u.effects.push(e);
    if (CONDITION_TEXT.has(e.id)) {
      this.log(`${u.name} is ${e.id}${e.ends === 'save' ? ' (save ends)' : ''}.`, u.side === 'heroes' ? 'bad' : 'good');
      this.emit({ t: 'status', id: u.id, text: e.id, good: false });
    }
    if (e.id === 'grabbed' || e.id === 'restrained' || e.id === 'prone') u.hidden = u.hidden && e.id === 'prone';
    return true;
  }

  gain(u: Unit, n: number, why = ''): void {
    if (n <= 0 || u.dead) return;
    u.resource += n;
    this.log(`${u.name}: +${n} ${u.resourceName}${why ? ` (${why})` : ''}.`, 'info');
    if (u.id === (this.current?.id ?? '')) u.growth = Math.max(u.growth, u.resource);
  }

  addSurges(u: Unit, n: number): void {
    if (n <= 0 || u.dead) return;
    u.surges += n;
    this.emit({ t: 'status', id: u.id, text: `+${n} surge${n === 1 ? '' : 's'}`, good: true });
    this.log(`${u.name} gains ${n} surge${n === 1 ? '' : 's'}.`, 'good');
  }

  addTemp(u: Unit, n: number): void {
    if (u.dead || u.squad) return;
    if (n > u.temp) u.temp = n;
    this.emit({ t: 'heal', id: u.id, n: 0, hp: u.stamina, temp: u.temp });
    this.log(`${u.name} has ${u.temp} temporary Stamina.`, 'good');
  }

  *healBy(u: Unit, n: number): Flow {
    if (u.dead || u.squad || n <= 0) return;
    const before = u.stamina;
    u.stamina = Math.min(u.max, u.stamina + n);
    const got = u.stamina - before;
    this.emit({ t: 'heal', id: u.id, n: got, hp: u.stamina, temp: u.temp });
    this.log(`${u.name} regains ${got} Stamina.`, 'good');
    if (got > 0)
      for (const c of this.living('heroes'))
        if (this.feature(c, 'domain_life') && !c.fight.has('life') && this.gap(c, u) <= 10) {
          c.fight.add('life');
          this.gain(c, 2, 'Life domain');
        }
  }

  /** Spends a Recovery. Creatures the enemy controls have none and regain a third instead. */
  *recover(u: Unit): Flow<boolean> {
    if (u.dead) return false;
    if (u.side === 'heroes') {
      if (u.recoveries <= 0) {
        this.log(`${u.name} has no Recoveries left.`, 'bad');
        return false;
      }
      u.recoveries--;
    }
    yield* this.healBy(u, u.recoveryValue);
    return true;
  }

  /** Effects a Healing Grace style ability could end. */
  endable(u: Unit): Effect[] {
    return u.effects.filter((e) => e.ends === 'save' || e.ends === 'eot');
  }

  *endOne(u: Unit): Flow<boolean> {
    const list = this.endable(u);
    const prone = u.effects.find((e) => e.id === 'prone');
    if (!list.length && !prone) return false;
    const options: ChoiceOption[] = [...list.map((e, i) => ({ id: `e${i}`, label: `End ${this.effectName(e)}` })), ...(prone && !this.has(u, 'cant_stand') ? [{ id: 'prone', label: 'Stand up' }] : [])];
    if (!options.length) return false;
    const pick = options.length === 1 ? (options[0] as ChoiceOption).id : yield* this.choose(u, 'end_effect', `${u.name}: end which effect?`, '', options);
    const e = pick === 'prone' ? prone : list[Number(pick.slice(1))];
    if (e) {
      this.drop(u, e);
      this.log(`${this.effectName(e)} ends on ${u.name}.`, 'good');
    }
    return !!e;
  }

  // ---------------------------------------------------------------- damage

  /**
   * Deals damage and everything that follows from it: reactions, weakness, immunity, temporary
   * Stamina, resources, dropping to 0. Returns the damage that got through.
   */
  *hurt(t: Unit, amount: number, o: { src?: Unit; type?: string; cast?: Cast; pure?: boolean; quiet?: boolean; surge?: boolean; collision?: boolean } = {}): Flow<number> {
    if (t.dead || amount <= 0) return 0;
    let n = amount;
    const reacts = t.side === 'heroes' && !o.pure;
    if (reacts) n = yield* this.reactToDamage(t, n, o);
    if (!o.pure) {
      const weak = Math.max(o.type ? (t.weaknesses[o.type] ?? 0) : 0, ...t.effects.filter((e) => e.id === 'damage_weakness' && (!e.type || e.type === o.type)).map((e) => e.n ?? 0), 0);
      if (weak) n += weak;
      const imm = Math.max(o.type ? (t.immunities[o.type] ?? 0) : 0, t.immunities['damage'] ?? 0);
      if (imm) n = Math.max(0, n - imm);
    }
    if (n <= 0) {
      this.log(`${t.name} takes no damage.`, 'plain');
      return 0;
    }
    if (t.squad) {
      yield* this.hurtSquad(t, n, o);
      if (o.src) yield* this.afterDamage(t, n, o);
      return n;
    }
    const wasWinded = this.winded(t);
    const wasDying = this.dying(t);
    const soak = Math.min(t.temp, n);
    t.temp -= soak;
    t.stamina -= n - soak;
    t.damageThisTurn += n;
    if (o.src) t.hurtBy.add(o.src.id);
    this.emit({ t: 'damage', id: t.id, n, ...(o.type ? { type: o.type } : {}), hp: t.stamina, temp: t.temp });
    this.log(`${t.name} takes ${n}${o.type ? ` ${o.type}` : ''} damage.`, t.side === 'heroes' ? 'bad' : 'good');
    if (t.side === 'heroes') {
      if (t.stamina <= -Math.floor(t.max / 2)) yield* this.die(t);
      else {
        if (t.hero?.classId === 'fury' && !t.round.has('hurt')) {
          t.round.add('hurt');
          this.gain(t, 1, 'hurt');
        }
        const low = this.winded(t) || this.dying(t);
        if (t.hero?.classId === 'fury' && low && !t.fight.has('winded')) {
          t.fight.add('winded');
          this.gain(t, this.d3(), 'winded');
        }
        if (this.dying(t) && !wasDying) yield* this.fallDying(t, o.src);
        else if (this.winded(t) && !wasWinded) this.log(`${t.name} is winded.`, 'bad');
      }
      if (t.persist.length && t.damageThisTurn >= 5 * t.chars.R) {
        t.persist = [];
        this.log(`${t.name} loses hold of the spells they were keeping up.`, 'bad');
      }
    } else if (t.stamina <= 0) yield* this.die(t);
    else if (this.winded(t) && !wasWinded) this.log(`${t.name} is winded.`, 'good');
    yield* this.afterDamage(t, n, o);
    return n;
  }

  private *fallDying(t: Unit, src?: Unit): Flow {
    this.log(`${t.name} is dying: still fighting, but every action costs blood. Help them spend a Recovery.`, 'bad');
    this.emit({ t: 'status', id: t.id, text: 'dying', good: false });
    if (t.marked) delete t.marked;
    if (this.feature(t, 'relentless') && src && this.canTrigger(t)) {
      const foes = this.freeStrikeTargets(t);
      if (foes.length) {
        this.log(`${t.name} is relentless!`, 'good');
        const hit = yield* this.freeStrike(t, { prompt: 'Relentless: make a free strike', optional: true });
        if (hit?.dead && t.recoveries > 0) yield* this.recover(t);
      }
    }
  }

  d3(): number {
    return Math.ceil(this.rng.die(6) / 2);
  }

  private *hurtSquad(t: Unit, n: number, o: { type?: string }): Flow {
    const s = this.squads.get(t.squad as string) as Squad;
    const alive = (): Unit[] => this.units.filter((u) => u.squad === s.id && !u.dead);
    s.pool = Math.max(0, s.pool - n);
    this.emit({ t: 'damage', id: t.id, n, ...(o.type ? { type: o.type } : {}), hp: s.pool, temp: 0 });
    this.log(`${t.name} takes ${n}${o.type ? ` ${o.type}` : ''} damage (squad at ${s.pool}).`, 'good');
    const shouldLive = Math.ceil(s.pool / s.per);
    let kills = alive().length - shouldLive;
    if (kills <= 0) return;
    // The one that was hit falls first, then whoever is nearest.
    const order = [t, ...alive().filter((u) => u !== t).sort((a, b) => this.gap(t, a) - this.gap(t, b) || a.id.localeCompare(b.id))].filter((u) => !u.dead);
    for (const u of order) {
      if (kills-- <= 0) break;
      yield* this.die(u);
    }
  }

  *die(t: Unit): Flow {
    if (t.dead) return;
    t.dead = true;
    t.effects = [];
    this.emit({ t: 'down', id: t.id });
    this.log(`${t.name} ${t.side === 'heroes' ? 'dies' : 'falls'}.`, t.side === 'heroes' ? 'bad' : 'good');
    for (const x of this.units) x.effects = x.effects.filter((e) => !(e.id === 'grabbed' && e.src === t.id));
    for (let i = this.zones.length - 1; i >= 0; i--) if (this.zones[i]?.owner === t.id) this.zones.splice(i, 1);
    for (const h of this.living('heroes')) {
      const was = h.marked === t.id ? 'mark' : h.judged === t.id ? 'judgment' : null;
      if (!was) continue;
      delete (h as { marked?: string; judged?: string })[was === 'mark' ? 'marked' : 'judged'];
      if (!this.canTrigger(h) || this.dying(h) || this.over()) continue;
      const ab = h.abilities.find((a) => a.id === was) as Ability;
      const opts = this.enemies(h).filter((e) => this.gap(h, e) <= (ab.distance.ranged ?? 0) && this.sight(h, e) > 0);
      if (!opts.length) continue;
      const got = yield* this.pickUnits(h, `free_${was}`, `${t.name} is down. ${h.name}: ${was === 'mark' ? 'mark' : 'judge'} a new enemy (free)`, opts.map((e) => ({ id: e.id })), 0, 1, true);
      const next = got?.[0];
      if (next) yield* SCRIPTS[was]!.apply!(this, h, next);
    }
  }

  /** Resource gains and triggers that key off damage having been dealt. */
  private *afterDamage(t: Unit, n: number, o: { src?: Unit; type?: string; cast?: Cast; surge?: boolean }): Flow {
    const src = o.src;
    for (const h of this.living('heroes')) {
      if (h.marked === t.id && src?.side === 'heroes' && !h.round.has('mark')) {
        h.round.add('mark');
        this.gain(h, 1, 'marked enemy hurt');
      }
      if (h.hero?.classId === 'elementalist' && o.type && o.type !== 'holy' && !h.round.has('typed') && (h === t || this.gap(h, t) <= 10)) {
        h.round.add('typed');
        this.gain(h, 1, `${o.type} damage`);
      }
      if (this.feature(h, 'domain_war') && !h.fight.has('war') && t.damageThisTurn > 10 + h.level && this.gap(h, t) <= 10) {
        h.fight.add('war');
        this.gain(h, 2, 'War domain');
      }
    }
    if (src?.hero?.classId === 'censor' && src.judged === t.id && !src.round.has('dealt')) {
      src.round.add('dealt');
      this.gain(src, 1, 'judged enemy hurt');
    }
    if (t.hero?.classId === 'censor' && src && t.judged === src.id && !t.round.has('taken')) {
      t.round.add('taken');
      this.gain(t, 1, 'hurt by the judged');
    }
    if (o.surge && src?.hero?.classId === 'shadow' && !src.round.has('surge')) {
      src.round.add('surge');
      this.gain(src, 1, 'surge damage');
    }
    // Violence Will Not Aid Thee: the first time on a turn the target hurts another creature, it is struck back.
    if (src && src !== t && !src.dead) {
      const v = src.effects.find((e) => e.id === 'violence');
      if (v && !src.turn.has('violence')) {
        src.turn.add('violence');
        const d = this.rng.die(10);
        this.log(`${src.name} is punished for the violence.`, 'good');
        yield* this.hurt(src, d, { type: 'lightning', ...(v.src ? { src: this.unit(v.src) } : {}) });
      }
    }
    if (t.side === 'heroes' && src) yield* this.lifeForLife(t);
    // Ward of Surprising Reactivity
    if (src && t.side === 'heroes' && !t.dead && !src.dead && this.feature(t, 'ward_of_surprising_reactivity') && this.gap(t, src) === 1 && this.canTrigger(t) && src.side !== t.side) {
      if (yield* this.offer(t, 'ward', `${src.name} hurt ${t.name}. Push it away?`, 'Ward of Surprising Reactivity: push an adjacent attacker up to 4 squares.', 'Push it', 'Free'))
        yield* this.forceMove(t, src, 'push', 2 * t.chars.R, {});
    }
  }

  /** Every reaction a hero has to being hurt, offered as one question. */
  private *reactToDamage(t: Unit, amount: number, o: { src?: Unit; type?: string; cast?: Cast; collision?: boolean }): Flow<number> {
    let n = amount;
    const options: ChoiceOption[] = [];
    const act = new Map<string, () => Flow>();
    const potDown = (): void => {
      if (o.cast) o.cast.pot.set(t.id, (o.cast.pot.get(t.id) ?? 0) - 1);
    };
    for (const h of this.living('heroes')) {
      if (h.triggerUsed || !this.canTrigger(h)) continue;
      if (h.abilities.some((a) => a.id === 'parry') && o.src) {
        const reach = (far: boolean): boolean => h === t || this.parrySpots(h, t, far).length > 0;
        const range = (r: number): boolean => h === t || (this.gap(h, t) <= r && this.sight(h, t) > 0);
        if (range(2) && reach(false)) {
          options.push({ id: `parry:${h.id}`, label: `${h.name}: Parry`, detail: `${n} becomes ${Math.floor(n / 2)}. Shift 1.` });
          act.set(`parry:${h.id}`, function* (this: DrawSteelBattle): Flow {
            h.triggerUsed = true;
            if (h !== t) yield* this.parryShift(h, t, false);
            n = Math.floor(n / 2);
            potDown();
            this.log(`${h.name} parries.`, 'good');
          }.bind(this));
        } else if (h.resource >= 1 && range(1 + h.chars.R) && reach(true)) {
          options.push({ id: `parry2:${h.id}`, label: `${h.name}: Parry (1 focus)`, detail: `${n} becomes ${Math.floor(n / 2)}. Shift 2.` });
          act.set(`parry2:${h.id}`, function* (this: DrawSteelBattle): Flow {
            h.triggerUsed = true;
            h.resource--;
            yield* this.parryShift(h, t, true);
            n = Math.floor(n / 2);
            potDown();
            this.log(`${h.name} parries.`, 'good');
          }.bind(this));
        }
      }
      if (h === t && h.abilities.some((a) => a.id === 'in_all_this_confusion')) {
        options.push({ id: 'confusion', label: `${h.name}: In All This Confusion`, detail: `${n} becomes ${Math.floor(n / 2)}, then teleport 4.` });
        act.set('confusion', function* (this: DrawSteelBattle): Flow {
          h.triggerUsed = true;
          n = Math.floor(n / 2);
          if (o.cast) o.cast.notes['confusion'] = h.id;
          else yield* this.teleport(h, 4, 'In All This Confusion: teleport up to 4 squares');
        }.bind(this));
      }
    }
    if (options.length) {
      const why = `${o.src ? `${o.src.name} hits ${t.name}` : `${t.name} is about to be hurt`} for ${amount}${o.type ? ` ${o.type}` : ''}`;
      const after = t.stamina - Math.max(0, amount - t.temp);
      const pick = yield* this.choose(t, 'react_damage', why, `${t.name} has ${t.stamina}${t.temp ? ` + ${t.temp}` : ''} Stamina${after <= 0 ? ' and would be dying' : ''}. Each hero gets one triggered action a round.`, [{ id: 'no', label: 'Take it' }, ...options]);
      const f = act.get(pick);
      if (f) yield* f();
    }
    return n;
  }

  /** Squares a parrying hero could shift to so that they stand next to the one being hit. */
  private parrySpots(h: Unit, t: Unit, far: boolean): Pt[] {
    const cells = this.shiftCells(h, far ? h.chars.R : 1);
    return cells.filter((c) => gap(c, h.n, t.pos, t.n) === 1);
  }
  private *parryShift(h: Unit, t: Unit, far: boolean): Flow {
    if (this.gap(h, t) === 1) return;
    const spots = this.parrySpots(h, t, far);
    const c = yield* this.pickCell(h, 'parry_shift', `${h.name}: shift next to ${t.name}`, spots);
    if (typeof c === 'object' && 'x' in c) yield* this.walk(h, this.shiftPath(h, far ? h.chars.R : 1, c), true);
  }

  // ---------------------------------------------------------------- movement

  /** Cost for u to step from a to b, or Infinity. */
  private stepCost(u: Unit, a: Pt, b: Pt, shift: boolean): number {
    if (!this.grid.fits(b, u.n) || this.grid.cutsCorner(a, b, u.n)) return Infinity;
    let rough = false;
    for (const c of footprint(b, u.n)) {
      const t = this.grid.at(c.x, c.y);
      if (t === 'difficult' || t === 'hazard') rough = true;
      if (shift && t === 'hazard') return Infinity;
      if (this.roughZone(u, c)) rough = true;
      const other = this.at(c, u.id);
      if (other && other.side !== u.side && !(this.grabbing(u) === other)) rough = true;
    }
    if (shift && (rough || footprint(a, u.n).some((c) => this.grid.at(c.x, c.y) === 'difficult' || this.roughZone(u, c)))) return Infinity;
    const fear = u.effects.find((e) => e.id === 'frightened');
    if (fear?.src) {
      const f = this.unit(fear.src);
      if (!f.dead && gap(b, u.n, f.pos, f.n) < gap(a, u.n, f.pos, f.n)) return Infinity;
    }
    return 1 + (rough ? 1 : 0) + (this.has(u, 'prone') ? 1 : 0);
  }

  private roughZone(u: Unit, c: Pt): boolean {
    return this.zones.some((z) => z.difficult && z.hurts === u.side && z.cells.has(key(c.x, c.y)));
  }

  canStand(u: Unit, p: Pt): boolean {
    return this.grid.fits(p, u.n) && footprint(p, u.n).every((c) => !this.at(c, u.id));
  }

  /** Creatures that would get an opportunity attack for one step. */
  private watchers(u: Unit, a: Pt, b: Pt): Unit[] {
    if (this.trait(u, 'Crafty')) return [];
    return this.enemies(u).filter((e) => this.canTrigger(e) && gap(a, u.n, e.pos, e.n) <= 1 && gap(b, u.n, e.pos, e.n) > 1 && !u.hidden && this.swing(e, u, null, 'melee', undefined, true).net >= 0);
  }

  /** Every square u can walk to. Squares with a safe path use it; the rest say who gets to strike. */
  moves(u: Unit, budget: number): MoveOption[] {
    if (budget <= 0) return [];
    const safe = reachable(u.pos, budget, (a, b) => (this.watchers(u, a, b).length ? Infinity : this.stepCost(u, a, b, false)));
    const all = reachable(u.pos, budget, (a, b) => this.stepCost(u, a, b, false));
    const out: MoveOption[] = [];
    for (const [k, r] of all) {
      const x = k % 1024;
      const y = Math.floor(k / 1024);
      if (!r.path.length || !this.canStand(u, { x, y })) continue;
      const s = safe.get(k);
      const use = s ?? r;
      const warn: string[] = [];
      if (!s) {
        const who = new Set<string>();
        let from = u.pos;
        for (const p of r.path) {
          for (const w of this.watchers(u, from, p)) who.add(w.name);
          from = p;
        }
        warn.push(`${[...who].join(', ')} can strike you on the way`);
      }
      const gas = this.zones.find((z) => z.perSquare && z.hurts === u.side && use.path.some((p) => z.cells.has(key(p.x, p.y))));
      if (gas?.perSquare) warn.push(`${gas.name} hurts for ${gas.perSquare.n} a square`);
      out.push({ x, y, cost: use.cost, path: use.path, ...(warn.length ? { warn: warn.join('. ') } : {}) });
    }
    return out;
  }

  shiftCells(u: Unit, n: number): Pt[] {
    if (this.has(u, 'slowed') || this.speed(u) === 0) return [];
    const r = reachable(u.pos, Math.min(n, this.speed(u)), (a, b) => (this.stepCost(u, a, b, true) === Infinity ? Infinity : 1));
    return [...r.entries()].filter(([, v]) => v.path.length).map(([k]) => ({ x: k % 1024, y: Math.floor(k / 1024) })).filter((p) => this.canStand(u, p));
  }
  shiftPath(u: Unit, n: number, to: Pt): Pt[] {
    const r = reachable(u.pos, Math.min(n, this.speed(u)), (a, b) => (this.stepCost(u, a, b, true) === Infinity ? Infinity : 1));
    return r.get(key(to.x, to.y))?.path ?? [];
  }

  *shift(u: Unit, n: number, prompt: string, only?: (p: Pt) => boolean): Flow<number> {
    const cells = this.shiftCells(u, n).filter((c) => !only || only(c));
    if (!cells.length) return 0;
    const c = yield* this.pickCell(u, 'shift', prompt, cells, { skip: true });
    if (typeof c !== 'object' || !('x' in c)) return 0;
    const path = this.shiftPath(u, n, c);
    yield* this.walk(u, path, true);
    return path.length;
  }

  /** Walks a path square by square, resolving everything a step can set off. Returns squares actually moved. */
  *walk(u: Unit, path: readonly Pt[], shift: boolean): Flow<number> {
    let done: Pt[] = [];
    let moved = 0;
    const flush = (): void => {
      if (done.length) this.emit({ t: 'step', id: u.id, path: done, how: shift ? 'shift' : 'walk' });
      done = [];
    };
    for (const to of path) {
      if (u.dead) break;
      if (!shift) {
        const watchers = this.watchers(u, u.pos, to);
        if (watchers.length) {
          flush();
          const asked = new Set<string>();
          for (const w of watchers) {
            if (u.dead) break;
            if (w.dead || asked.has(w.id)) continue;
            if (w.squad) {
              const mates = watchers.filter((x) => x.squad === w.squad && !x.dead);
              mates.forEach((x) => asked.add(x.id));
              this.log(`${mates.length > 1 ? `${mates.length} of ${this.squads.get(w.squad)?.label}` : w.name} strike${mates.length > 1 ? '' : 's'} as ${u.name} leaves.`, 'bad');
              this.emit({ t: 'strike', id: w.id, targets: [u.id], style: 'melee' });
              yield* this.hurt(u, mates.reduce((s, x) => s + x.freeStrike, 0), { src: w, ...this.freeType(w) });
            } else yield* this.freeStrike(w, { only: [u.id], prompt: `${u.name} is leaving. Opportunity attack?`, optional: true, auto: true });
          }
          if (u.dead || this.speed(u) === 0) break;
        }
      }
      const from = { ...u.pos };
      u.pos = { ...to };
      done.push({ ...to });
      moved++;
      const held = this.grabbing(u);
      if (held && this.gap(u, held) > 1) {
        held.pos = from;
        flush();
        this.emit({ t: 'step', id: held.id, path: [from], how: 'forced' });
      }
      for (const z of this.zones)
        if (z.perSquare && z.hurts === u.side && footprint(u.pos, u.n).some((c) => z.cells.has(key(c.x, c.y)))) {
          flush();
          this.log(`${z.name}!`, 'bad');
          yield* this.hurt(u, z.perSquare.n, { type: z.perSquare.type, src: this.unit(z.owner) });
        }
    }
    flush();
    if (u.hidden && this.enemies(u).some((e) => this.sight(e, u) === 2)) this.reveal(u);
    this.checkGrabs();
    return moved;
  }

  reveal(u: Unit): void {
    if (!u.hidden) return;
    u.hidden = false;
    u.turn.add('was_hidden');
    this.log(`${u.name} is no longer hidden.`, 'plain');
  }

  private checkGrabs(): void {
    for (const x of this.units) {
      const g = x.effects.find((e) => e.id === 'grabbed');
      if (g?.src && this.gap(this.unit(g.src), x) > 1) this.drop(x, g);
    }
  }

  *teleport(u: Unit, n: number, prompt: string, o: { who?: Unit } = {}): Flow<boolean> {
    const cells: CellOption[] = [];
    for (let y = u.pos.y - n; y <= u.pos.y + n; y++)
      for (let x = u.pos.x - n; x <= u.pos.x + n; x++) {
        const p = { x, y };
        if ((x === u.pos.x && y === u.pos.y) || !this.canStand(u, p) || this.grid.sight(u.pos, u.n, p, u.n) === 0) continue;
        const cover = this.enemies(u).every((e) => this.grid.sight(e.pos, e.n, p, u.n) < 2);
        cells.push({ x, y, ...(cover ? { note: 'Out of clear sight' } : {}) });
      }
    const c = yield* this.pickCell(o.who ?? u, 'teleport', prompt, cells, { skip: true, from: u.id });
    if (typeof c !== 'object' || !('x' in c)) return false;
    u.pos = { x: c.x, y: c.y };
    this.emit({ t: 'step', id: u.id, path: [{ ...u.pos }], how: 'teleport' });
    u.effects = u.effects.filter((e) => e.id !== 'grabbed' && e.id !== 'restrained' && !(e.id === 'prone' && !this.has(u, 'cant_stand')));
    if (u.hidden && this.enemies(u).some((e) => this.sight(e, u) === 2)) this.reveal(u);
    this.checkGrabs();
    return true;
  }

  // ---------------------------------------------------------------- forced movement

  /** Where a push, pull or slide can end, and what it slams into. */
  forcedCells(src: Pt, srcN: number, t: Unit, how: 'push' | 'pull' | 'slide', n: number): Array<CellOption & { path: Pt[]; slam?: { what: 'object' | 'creature'; id?: string; left: number } }> {
    type Node = { p: Pt; path: Pt[] };
    const out = new Map<string, CellOption & { path: Pt[]; slam?: { what: 'object' | 'creature'; id?: string; left: number } }>();
    let front: Node[] = [{ p: t.pos, path: [] }];
    const seen = new Set<number>([key(t.pos.x, t.pos.y)]);
    for (let i = 0; i < n; i++) {
      const next: Node[] = [];
      for (const node of front)
        for (const d of DIRS) {
          const q = { x: node.p.x + d.x, y: node.p.y + d.y };
          const g0 = gap(src, srcN, node.p, t.n);
          const g1 = gap(src, srcN, q, t.n);
          if (how === 'push' && g1 <= g0) continue;
          if (how === 'pull' && (g1 >= g0 || g1 < 1)) continue;
          const left = n - i;
          if (!this.grid.fits(q, t.n)) {
            // Slamming a corner diagonally counts as hitting the wall only if the square itself is solid.
            const id = `w${node.p.x},${node.p.y}`;
            const dmg = 2 + left;
            const old = out.get(id);
            if (!old || (old.slam?.left ?? 0) < left) out.set(id, { ...q, note: `Slams into the ${this.grid.inside(q.x, q.y) && this.grid.at(q.x, q.y) === 'low' ? 'cover' : 'wall'}: ${dmg} damage`, bad: true, path: node.path, slam: { what: 'object', left } });
            continue;
          }
          if (this.grid.cutsCorner(node.p, q, t.n)) continue;
          const other = footprint(q, t.n).map((c) => this.at(c, t.id)).find(Boolean);
          if (other) {
            const id = `c${other.id}`;
            const old = out.get(id);
            if (!old || (old.slam?.left ?? 0) < left) out.set(id, { ...q, note: `Slams into ${other.name}: ${left} damage to both`, bad: true, path: node.path, slam: { what: 'creature', id: other.id, left } });
            continue;
          }
          const k = key(q.x, q.y);
          if (seen.has(k)) continue;
          seen.add(k);
          const path = [...node.path, q];
          out.set(`o${k}`, { ...q, path });
          next.push({ p: q, path });
        }
      front = next;
    }
    // One entry per square; an open square beats a slam drawn on the same square.
    const bySquare = new Map<number, CellOption & { path: Pt[]; slam?: { what: 'object' | 'creature'; id?: string; left: number } }>();
    for (const c of out.values()) {
      const k = key(c.x, c.y);
      const old = bySquare.get(k);
      if (!old || (c.slam?.left ?? 0) > (old.slam?.left ?? 0)) bySquare.set(k, c);
    }
    return [...bySquare.values()];
  }

  /** The distance after size, stability and bonuses. */
  private forcedDistance(src: Unit, t: Unit, n: number, o: { ab?: Ability; ignoreStability?: boolean }): number {
    let d = n;
    if (o.ab && o.ab.keywords.includes('Weapon') && o.ab.keywords.includes('Melee') && src.sizeRank > t.sizeRank) d += 1;
    if (!o.ignoreStability) d -= t.stability;
    return Math.max(0, d);
  }

  *forceMove(src: Unit, t: Unit, how: 'push' | 'pull' | 'slide', n: number, o: { ab?: Ability; ignoreStability?: boolean; chooser?: Unit; from?: Unit; noRedirect?: boolean }): Flow<number> {
    if (t.dead || n <= 0) return 0;
    const grab = this.has(t, 'grabbed');
    if (this.has(t, 'restrained') || (grab && grab.src !== src.id)) {
      this.log(`${t.name} can't be moved.`, 'plain');
      return 0;
    }
    // Lines of Force: the fury turns forced movement aimed at them or a neighbor onto somebody else.
    if (!o.noRedirect && src.side === 'foes' && t.side === 'heroes') {
      const f = this.living('heroes').find((h) => h.abilities.some((a) => a.id === 'lines_of_force') && !h.triggerUsed && this.canTrigger(h) && this.gap(h, t) <= 1);
      if (f) {
        const others = this.living().filter((x) => x !== t && x.side === 'foes' && x.sizeRank <= t.sizeRank && this.gap(f, x) <= 1);
        if (others.length) {
          const got = yield* this.pickUnits(f, 'lines_of_force', `${src.name} would ${how} ${t.name} ${n}. Lines of Force: push someone else ${n + f.chars.M} instead?`, others.map((x) => ({ id: x.id })), 0, 1, true);
          const x = got?.[0];
          if (x) {
            f.triggerUsed = true;
            this.log(`${f.name} turns the force on ${x.name}.`, 'good');
            return yield* this.forceMove(f, x, 'push', n + f.chars.M, { noRedirect: true });
          }
        }
      }
    }
    const mover = o.from ?? src;
    let bonus = 0;
    const chooser = o.chooser ?? src;
    for (;;) {
      const dist = this.forcedDistance(src, t, n + bonus, o);
      const cells = dist > 0 ? this.forcedCells(mover.pos, mover.n, t, how, dist) : [];
      const extras: ExtraOption[] = [];
      const el = this.living('heroes').find((h) => src.side === 'heroes' && bonus === 0 && h.abilities.some((a) => a.id === 'explosive_assistance') && !h.triggerUsed && this.canTrigger(h) && this.gap(h, src) <= 10 && this.sight(h, src) > 0);
      if (el) {
        extras.push({ id: 'explode', label: `+${el.chars.R} squares`, detail: `${el.name}'s Explosive Assistance` });
        if (el.resource >= 1) extras.push({ id: 'explode2', label: `+${2 * el.chars.R} squares`, detail: `${el.name}'s Explosive Assistance, 1 essence` });
      }
      if (!cells.length && !extras.length) {
        this.log(`${t.name} holds their ground.`, 'plain');
        return 0;
      }
      const c = yield* this.pickCell(chooser, 'forced', `${how[0]?.toUpperCase()}${how.slice(1)} ${t.name} up to ${dist}`, cells, { skip: true, extras, from: t.id });
      if (typeof c === 'object' && 'extra' in c && el) {
        el.triggerUsed = true;
        bonus = c.extra === 'explode2' ? 2 * el.chars.R : el.chars.R;
        if (c.extra === 'explode2') el.resource--;
        this.log(`${el.name} adds an explosion: +${bonus} squares.`, 'good');
        continue;
      }
      if (typeof c !== 'object' || !('x' in c)) return 0;
      const chosen = cells.find((x) => x.x === c.x && x.y === c.y);
      if (!chosen) return 0;
      return yield* this.applyForced(src, t, how, chosen);
    }
  }

  private *applyForced(src: Unit, t: Unit, how: 'push' | 'pull' | 'slide', c: { path: Pt[]; slam?: { what: 'object' | 'creature'; id?: string; left: number } }): Flow<number> {
    const start = { ...t.pos };
    if (c.path.length) {
      this.emit({ t: 'step', id: t.id, path: c.path, how: 'forced' });
      for (const p of c.path) {
        t.pos = { ...p };
        for (const z of this.zones)
          if (z.perSquare && z.hurts === t.side && footprint(t.pos, t.n).some((q) => z.cells.has(key(q.x, q.y)))) yield* this.hurt(t, z.perSquare.n, { type: z.perSquare.type, src: this.unit(z.owner) });
      }
      this.log(`${t.name} is ${how === 'push' ? 'pushed' : how === 'pull' ? 'pulled' : 'slid'} ${c.path.length} square${c.path.length === 1 ? '' : 's'}.`, t.side === 'heroes' ? 'bad' : 'good');
    }
    this.checkGrabs();
    if (how === 'push' && src.hero?.classId === 'fury' && src.growth >= 4 && src === this.current && !src.turn.has('push') && src.side !== t.side) {
      src.turn.add('push');
      this.addSurges(src, 1);
    }
    if (c.slam) {
      if (c.slam.what === 'object') {
        let d = 2 + c.slam.left;
        if (how === 'push' && this.feature(src, 'primordial_strength')) d += src.chars.M;
        this.log(`${t.name} slams into something solid!`, 'big');
        yield* this.hurt(t, d, { src, collision: true });
      } else if (c.slam.id) {
        const other = this.unit(c.slam.id);
        this.log(`${t.name} slams into ${other.name}!`, 'big');
        yield* this.hurt(t, c.slam.left, { src, collision: true });
        yield* this.hurt(other, c.slam.left, { src, collision: true });
      }
    }
    if (t.hidden) this.reveal(t);
    return gap(start, t.n, t.pos, t.n);
  }

  // ---------------------------------------------------------------- power rolls

  /** Every edge and bane on one creature's roll against another, by name. */
  swing(u: Unit, t: Unit, ab: Ability | null, mode: Mode, at: Pt = u.pos, quickCheck = false): Swing {
    const edges: string[] = [];
    const banes: string[] = [];
    const strike = ab ? ab.keywords.includes('Strike') : true;
    const melee = mode === 'melee' || (mode === 'area' && !!ab?.keywords.includes('Melee'));
    if (this.has(t, 'prone') && melee) edges.push('target prone');
    if (this.has(t, 'restrained')) edges.push('target restrained');
    if (this.has(u, 'prone') && strike) banes.push('prone');
    if (this.has(u, 'restrained')) banes.push('restrained');
    if (this.has(u, 'weakened')) banes.push('weakened');
    const fear = this.has(u, 'frightened');
    if (fear?.src === t.id) banes.push('frightened of them');
    if (this.has(t, 'frightened')?.src === u.id) edges.push('they fear you');
    const g = this.has(u, 'grabbed');
    if (g && g.src !== t.id) banes.push('grabbed');
    const taunt = this.has(u, 'taunted');
    if (taunt?.src && taunt.src !== t.id) {
      const by = this.unit(taunt.src);
      if (!by.dead && this.sight(u, by, at) > 0) banes.push('taunted', 'taunted');
    }
    if (mode === 'ranged' && strike && this.enemies(u).some((e) => gap(at, u.n, e.pos, e.n) <= 1)) banes.push('enemy adjacent');
    if (mode === 'melee' && strike && this.flanking(u, t, at)) edges.push('flanking');
    const damaging = !ab || !ab.roll || ab.roll.tiers.some((x) => x.some((p) => p.k === 'damage'));
    if (damaging && this.sight(u, t, at) === 1) banes.push('cover');
    if (this.has(t, 'defending')) banes.push('defending', 'defending');
    if (u.hidden || u.turn.has('was_hidden')) edges.push('hidden');
    if (u.side === 'heroes')
      for (const m of this.living('heroes'))
        if (m.marked === t.id && this.sight(m, t) > 0 && (m === u || this.sight(m, u) > 0)) {
          edges.push('marked');
          break;
        }
    if (t.effects.some((e) => e.id === 'aided' && this.unit(e.src ?? u.id).side === u.side && e.src !== u.id)) edges.push('aided');
    if (u.effects.some((e) => e.id === 'edge_next_roll')) edges.push('inspired');
    if (u.effects.some((e) => e.id === 'bane_next_roll')) banes.push('cursed');
    if (strike && u.effects.some((e) => e.id === 'bane_next_strike')) banes.push('distracted');
    if (strike && u.effects.some((e) => e.id === 'reckless' || e.id === 'reckless_safe')) edges.push('reckless');
    if (strike && t.effects.some((e) => e.id === 'reckless')) edges.push('target reckless');
    if (ab?.id === 'bow' && !quickCheck && !u.turn.has('moved')) edges.push('steady aim');
    if (ab?.id === 'knockback' && u.hero?.classId === 'fury' && u.growth >= 6) edges.push('growing ferocity');
    return { edges, banes, net: net(edges.length, banes.length) };
  }

  private flanking(u: Unit, t: Unit, at: Pt): boolean {
    if (gap(at, u.n, t.pos, t.n) !== 1) return false;
    if (!this.canTrigger(u)) return false;
    const cx = (p: Pt, n: number): Pt => ({ x: p.x + n / 2, y: p.y + n / 2 });
    const a = cx(at, u.n);
    return this.allies(u).some((f) => {
      if (gap(f.pos, f.n, t.pos, t.n) !== 1 || !this.canTrigger(f) || this.sight(f, t) === 0) return false;
      const b = cx(f.pos, f.n);
      if (a.x === b.x && a.y === b.y) return false;
      // The line between the two must cross opposite sides or opposite corners of the target's space.
      const l = t.pos.x;
      const r = t.pos.x + t.n;
      const top = t.pos.y;
      const bot = t.pos.y + t.n;
      const yAt = (x: number): number => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
      const xAt = (y: number): number => a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
      const between = (v: number, lo: number, hi: number): boolean => v >= lo - 1e-9 && v <= hi + 1e-9;
      const sidesX = Math.min(a.x, b.x) < l + 1e-9 && Math.max(a.x, b.x) > r - 1e-9 && between(yAt(l), top, bot) && between(yAt(r), top, bot);
      const sidesY = Math.min(a.y, b.y) < top + 1e-9 && Math.max(a.y, b.y) > bot - 1e-9 && between(xAt(top), l, r) && between(xAt(bot), l, r);
      return sidesX || sidesY;
    });
  }

  static tierOf(natural: number, total: number, swing: Swing['net']): 1 | 2 | 3 {
    if (natural >= 19) return 3;
    const t = total + (swing === 1 ? 2 : swing === -1 ? -2 : 0);
    let tier = t >= 17 ? 3 : t >= 12 ? 2 : 1;
    if (swing === 2) tier = Math.min(3, tier + 1);
    if (swing === -2) tier = Math.max(1, tier - 1);
    return tier as 1 | 2 | 3;
  }

  rollBonus(u: Unit, ab: Ability): number {
    if (!ab.roll) return 0;
    if (ab.roll.flat !== undefined) return ab.roll.flat;
    return Math.max(...ab.roll.chars.map((c) => u.chars[c]));
  }

  /** Chance of each tier, from all 100 results of 2d10. */
  tierChances(bonus: number, swing: Swing['net']): [number, number, number] {
    const n: [number, number, number] = [0, 0, 0];
    for (let a = 1; a <= 10; a++) for (let b = 1; b <= 10; b++) n[(DrawSteelBattle.tierOf(a + b, a + b + bonus, swing) - 1) as 0 | 1 | 2]++;
    return [n[0] / 100, n[1] / 100, n[2] / 100];
  }

  // ---------------------------------------------------------------- abilities: numbers

  distanceOf(u: Unit, ab: Ability, mode: 'melee' | 'ranged'): number {
    let d = mode === 'melee' ? (ab.distance.melee ?? 0) : (ab.distance.ranged ?? 0);
    if (!d) return 0;
    if (ab.keywords.includes('Weapon') && !ab.kitIncluded && u.hero) d += kitDistance(u, mode);
    if (mode === 'ranged' && ab.keywords.includes('Magic') && this.feature(u, 'prayer_of_distance')) d += 2;
    if (ab.id === 'bow' && this.hasCaptain(u)) d += 5;
    return d;
  }

  hasCaptain(u: Unit): boolean {
    const s = u.squad ? this.squads.get(u.squad) : undefined;
    return !!s?.captain && !this.unit(s.captain).dead;
  }

  /** How u would use ab on t: melee if it can, otherwise ranged. */
  modeFor(u: Unit, ab: Ability, t: Unit, at: Pt = u.pos): 'melee' | 'ranged' | null {
    const g = gap(at, u.n, t.pos, t.n);
    if (ab.distance.melee && g <= this.distanceOf(u, ab, 'melee')) return 'melee';
    if (ab.distance.ranged && g <= this.distanceOf(u, ab, 'ranged')) return 'ranged';
    return null;
  }

  /** Rolled damage for one damage part, before surges and the like. */
  partDamage(u: Unit, ab: Ability, p: Extract<TierPart, { k: 'damage' }>, tier: 1 | 2 | 3, mode: Mode, type?: string): number {
    let n = p.n;
    if (p.chars) n += Math.max(...p.chars.map((c) => u.chars[c]));
    if (u.hero) {
      const weapon = ab.keywords.includes('Weapon');
      if (weapon && !ab.kitIncluded) {
        if (mode === 'melee' || (mode === 'area' && ab.keywords.includes('Melee'))) n += kitDamage(u, 'melee')[tier - 1] ?? 0;
        else if (mode === 'ranged' || (mode === 'area' && ab.keywords.includes('Ranged'))) n += kitDamage(u, 'ranged')[tier - 1] ?? 0;
      }
      const magic = ab.keywords.includes('Magic');
      if (magic && this.feature(u, 'enchantment_of_destruction')) n += 1;
      if (magic && this.feature(u, 'acolyte_of_fire') && (ab.keywords.includes('Fire') || (ab.id === 'hurl_element' && type === 'fire'))) n += 1;
    } else if (ab.id === 'axe' && this.hasCaptain(u)) n += 1;
    return n;
  }

  potencyNumber(u: Unit, p: Potency): number {
    if (typeof p.value === 'number') return p.value;
    return this.potencyScore(u) - (p.value === 'weak' ? 2 : p.value === 'average' ? 1 : 0);
  }

  /** A short plain reading of one tier: "8 damage, push 2". */
  tierText(u: Unit, ab: Ability, tier: 1 | 2 | 3, mode: Mode, t?: Unit): string {
    const parts = ab.roll?.tiers[tier - 1] ?? [];
    const words = parts.flatMap((p): string[] => {
      const sticks = 'pot' in p && p.pot ? (t ? this.resists(t, p.pot.char) < this.potencyNumber(u, p.pot) : null) : true;
      if (sticks === false) return [];
      switch (p.k) {
        case 'damage':
          return [`${p.dice ? `${p.dice[0]}d${p.dice[1]}+` : ''}${this.partDamage(u, ab, p, tier, mode, ab.id === 'hurl_element' ? 'fire' : undefined)} damage`];
        case 'move':
          return [`${p.how} ${p.n}`];
        case 'cond':
          return [[...p.ids, ...(p.cantStand ? ['pinned down'] : [])].join(' and ')];
        case 'weakness':
          return [`weakness ${p.n}`];
        case 'baneNext':
          return ['bane on next roll'];
        case 'text':
          return [SCRIPTS[ab.id]?.tierNote?.[tier - 1] ?? p.text];
        default:
          return [];
      }
    });
    return words.join(', ') || 'nothing';
  }

  resists(t: Unit, c: Char): number {
    return t.chars[c];
  }

  // ---------------------------------------------------------------- abilities: targets

  legalTargets(u: Unit, ab: Ability, at: Pt = u.pos): Unit[] {
    const spec = ab.target;
    const pool =
      spec.who === 'ally'
        ? [...this.allies(u), ...(spec.orSelf ? [u] : [])]
        : spec.who === 'enemy' || spec.who === 'creature' || spec.who === 'special'
          ? this.enemies(u) // "creature" could include allies; we never offer to hurt a friend
          : [u];
    return pool.filter((t) => {
      if (t === u) return true;
      if (t.hidden && t.side !== u.side) return false;
      if (!this.modeFor(u, ab, t, at) || this.sight(u, t, at) === 0) return false;
      if ((ab.id === 'grab' || ab.id === 'knockback') && !this.canWrestle(u, t)) return false;
      if (ab.id === 'grab' && this.has(t, 'grabbed')) return false;
      return true;
    });
  }

  /** Grab and Knockback: your size or smaller, or up to your Might in size if Might is 2 or more. */
  private canWrestle(u: Unit, t: Unit): boolean {
    if (t.sizeRank <= u.sizeRank) return true;
    return u.chars.M >= 2 && t.n <= u.chars.M;
  }

  areas(u: Unit, ab: Ability, at: Pt = u.pos): Array<{ at: Pt; cells: Pt[]; hits: Unit[] }> {
    const d = ab.distance;
    let raw: Array<{ at: Pt; cells: Pt[] }> = [];
    if (d.burst) raw = [{ at, cells: this.grid.burst(at, u.n, d.burst) }];
    else if (d.cube) {
      const within = d.cube.within + (this.feature(u, 'prayer_of_distance') && ab.keywords.includes('Magic') && ab.keywords.includes('Ranged') ? 2 : 0);
      raw = this.grid.cubesWithin(at, u.n, d.cube.size, within);
    } else if (d.line) raw = this.grid.linesFrom(at, u.n, d.line.length, d.line.width);
    const want = ab.target.who;
    return raw.map((r) => {
      const set = new Set(r.cells.map((c) => key(c.x, c.y)));
      const hits = this.living().filter((x) => {
        if (x === u && !ab.target.andSelf) return false;
        if (want === 'enemy' && x.side === u.side) return false;
        if (want === 'ally' && x.side !== u.side) return false;
        return footprint(x === u ? at : x.pos, x.n).some((c) => set.has(key(c.x, c.y)));
      });
      return { ...r, hits };
    });
  }

  targetOption(u: Unit, ab: Ability, t: Unit, at: Pt = u.pos): TargetOption {
    const mode = this.modeFor(u, ab, t, at) ?? 'ranged';
    if (!ab.roll || t.side === u.side) return { id: t.id };
    const s = this.swing(u, t, ab, mode, at);
    const ch = this.tierChances(this.rollBonus(u, ab), s.net);
    const notes: string[] = [];
    if (s.edges.length) notes.push(`${s.edges.length > 1 ? 'Double edge' : 'Edge'}: ${s.edges.join(', ')}`);
    if (s.banes.length) notes.push(`${s.banes.length > 1 ? 'Double bane' : 'Bane'}: ${[...new Set(s.banes)].join(', ')}`);
    const extra = SCRIPTS[ab.id]?.note?.(this, u, at !== u.pos);
    if (extra) notes.push(extra);
    return { id: t.id, notes, odds: ([1, 2, 3] as const).map((k) => ({ label: `Tier ${k}`, chance: ch[k - 1] as number, result: this.tierText(u, ab, k, mode, t) })) };
  }

  /** What an ability costs right now. Shadows pay 1 less with an edge. */
  costOf(u: Unit, ab: Ability, targets?: Unit[]): number {
    let c = ab.cost ?? 0;
    if (c && u.hero?.classId === 'shadow' && ab.roll && ab.action === 'main') {
      const list = targets ?? this.legalTargets(u, ab);
      if (list.some((t) => this.swing(u, t, ab, this.modeFor(u, ab, t) ?? 'melee').net > 0)) c -= 1;
    }
    return c;
  }

  // ---------------------------------------------------------------- abilities: use

  /** Uses an ability start to finish. Returns false if the player backed out before anything happened. */
  *use(u: Unit, ab: Ability, opts: UseOptions = {}): Flow<boolean> {
    const script = SCRIPTS[ab.id];
    const c: Cast = {
      u, ab, opts, targets: [], mode: new Map(), natural: 0, total: 0, tier: new Map(), dealt: new Map(), pot: new Map(), boosts: {}, extra: new Map(), cost: 0, notes: {},
    };
    if (script?.custom) {
      const ok = yield* script.custom(this, u, c);
      if (ok && !c.notes['resolved']) yield* this.afterAbility(c);
      return ok;
    }
    // Pick targets
    const area = ab.distance.burst || ab.distance.cube || ab.distance.line;
    if (area) {
      const list = this.areas(u, ab).filter((a) => a.hits.length);
      if (!list.length) return false;
      const a = yield { kind: 'area', side: u.side, actor: u.id, tag: ab.id, prompt: `${ab.name}: choose the area`, areas: list.map((x) => ({ at: x.at, cells: x.cells, hits: x.hits.map((h) => h.id) })), cancel: true };
      if (!('area' in a)) return false;
      const pick = list[a.area];
      if (!pick) return false;
      c.targets = pick.hits;
      c.cells = pick.cells;
      for (const t of c.targets) c.mode.set(t.id, 'area');
    } else if (ab.target.who === 'self') {
      c.targets = [u];
      c.mode.set(u.id, 'self');
    } else {
      let legal = this.legalTargets(u, ab);
      if (opts.only) legal = legal.filter((t) => opts.only?.includes(t.id));
      if (!legal.length) return false;
      const max = typeof ab.target.count === 'number' ? ab.target.count : 1;
      const got = yield* this.pickUnits(u, ab.id, opts.prompt ?? `${ab.name}: choose ${max > 1 ? `up to ${max} targets` : 'a target'}`, legal.map((t) => this.targetOption(u, ab, t)), 1, max, true);
      if (!got?.length) return false;
      c.targets = got;
      for (const t of got) c.mode.set(t.id, this.modeFor(u, ab, t) ?? 'self');
    }
    if (script?.before && !(yield* script.before(this, u, c))) return false;
    // Pay
    if (!opts.free) {
      c.cost = this.costOf(u, ab, c.targets);
      if (u.side === 'heroes') u.resource -= c.cost;
      else this.malice -= c.cost;
    }
    yield* this.resolve(c);
    return true;
  }

  /** The roll and everything after it. Targets are already chosen. */
  *resolve(c: Cast): Flow {
    const { u, ab } = c;
    const script = SCRIPTS[ab.id];
    const first = c.targets[0];
    this.log(`${u.name} uses ${ab.name}${c.targets.length === 1 && first && first !== u ? ` on ${first.name}` : ''}.`, 'plain');
    if (c.cells) this.emit({ t: 'area', id: u.id, cells: c.cells, color: TYPE_COLORS[this.abilityType(ab) ?? ''] ?? '#D3877D' });
    else if (first && first !== u)
      this.emit({ t: 'strike', id: u.id, targets: c.targets.map((t) => t.id), style: ab.keywords.includes('Magic') ? 'magic' : c.mode.get(first.id) === 'ranged' ? 'ranged' : 'melee', color: TYPE_COLORS[this.abilityType(ab) ?? ''] ?? '#E8E7D9' });
    if (!ab.roll) {
      if (script?.after) yield* script.after(this, u, c);
      yield* this.afterAbility(c);
      return;
    }
    if (script?.preRoll) yield* script.preRoll(this, u, c);

    const dice = this.rng.dice(2, 10);
    c.natural = (dice[0] ?? 0) + (dice[1] ?? 0);
    const bonus = this.rollBonus(u, ab);
    c.total = c.natural + bonus;
    const swings = new Map<string, Swing>();
    for (const t of c.targets) {
      const s = this.swing(u, t, ab, c.mode.get(t.id) ?? 'melee');
      if (c.opts.extraEdge) {
        s.edges.push(c.opts.extraEdge);
        s.net = net(s.edges.length, s.banes.length);
      }
      swings.set(t.id, s);
      c.tier.set(t.id, DrawSteelBattle.tierOf(c.natural, c.total, s.net));
    }
    const crit = c.natural >= 19 && ab.action === 'main';
    this.emit({ t: 'roll', id: u.id, dice, bonus, total: c.total, label: ab.name, crit });
    const tiers = [...new Set(c.targets.map((t) => c.tier.get(t.id)))];
    const s0 = first ? swings.get(first.id) : undefined;
    const how = s0 && c.targets.length === 1 && s0.net !== 0 ? `, ${{ '-2': 'double bane', '-1': 'bane', '1': 'edge', '2': 'double edge' }[String(s0.net)]}` : '';
    this.log(`Roll ${dice.join(' + ')} ${bonus < 0 ? '-' : '+'} ${Math.abs(bonus)} = ${c.total}${how}: tier ${tiers.join(' and ')}${crit ? '. Critical hit!' : '.'}`, 'roll');
    // One-shot edges and banes are used up by this roll.
    u.effects = u.effects.filter((e) => e.id !== 'edge_next_roll' && e.id !== 'bane_next_roll' && !(e.id === 'bane_next_strike' && ab.keywords.includes('Strike')));
    for (const t of c.targets) t.effects = t.effects.filter((e) => !(e.id === 'aided' && this.unit(e.src ?? u.id).side === u.side && e.src !== u.id));

    if (u.side === 'heroes') yield* this.heroBoosts(c, swings);
    else yield* this.answerFoeRoll(c, swings);

    // Damage to everyone first, then effects one target at a time.
    const areaSquads = new Map<string, Unit[]>();
    for (const t of c.targets) {
      const tier = c.tier.get(t.id) as 1 | 2 | 3;
      const parts = ab.roll.tiers[tier - 1] ?? [];
      const mode = c.mode.get(t.id) ?? 'melee';
      for (const p of parts) {
        if (p.k !== 'damage') continue;
        if (p.pot && !this.lands(c, t, p.pot)) continue;
        const type = c.damageType ?? p.types?.[0];
        let n = this.partDamage(u, ab, p, tier, mode, type);
        if (p.dice) n += this.rng.dice(p.dice[0], p.dice[1]).reduce((a, b) => a + b, 0);
        n += (c.opts.bonus ?? 0) + (c.extra.get(t.id) ?? 0) + (script?.damage?.(this, u, t, c) ?? 0);
        const surges = c.boosts[`surge:${t.id}`] ?? 0;
        const viaToken = c.boosts[`token:${t.id}`] ? 2 : 0;
        if (surges + viaToken) n += (surges + viaToken) * this.highest(u);
        if (c.boosts[`mark:dmg:${t.id}`]) n += 2 * (this.living('heroes').find((h) => h.marked === t.id)?.chars.R ?? 0);
        if (c.cells && t.squad) {
          // An area only fells minions that stand in it, so the pool loses at most their share.
          const list = areaSquads.get(t.squad) ?? [];
          list.push(t);
          areaSquads.set(t.squad, list);
          n = Math.min(n, (this.squads.get(t.squad) as Squad).per);
        }
        const got = yield* this.hurt(t, n, { src: u, ...(type ? { type } : {}), cast: c, surge: surges + viaToken > 0 });
        c.dealt.set(t.id, (c.dealt.get(t.id) ?? 0) + got);
      }
    }
    const nearFirst = [...c.targets].sort((a, b) => (c.cells ? this.gap(u, a) - this.gap(u, b) : 0));
    for (const t of nearFirst) {
      const tier = c.tier.get(t.id) as 1 | 2 | 3;
      for (const p of ab.roll.tiers[tier - 1] ?? []) if (p.k !== 'damage') yield* this.applyPart(c, t, p, tier);
    }
    if (script?.after) yield* script.after(this, u, c);
    yield* this.markSpend(c);
    const conf = c.notes['confusion'];
    if (typeof conf === 'string' && !this.unit(conf).dead) yield* this.teleport(this.unit(conf), 4, 'In All This Confusion: teleport up to 4 squares');
    yield* this.afterAbility(c);
    if (crit && !u.dead) yield* this.critical(u);
  }

  abilityType(ab: Ability): string | undefined {
    const p = ab.roll?.tiers[1].find((x) => x.k === 'damage');
    return p && p.k === 'damage' ? p.types?.[0] : undefined;
  }

  lands(c: Cast, t: Unit, pot: Potency): boolean {
    const v = this.potencyNumber(c.u, pot) + (c.pot.get(t.id) ?? 0) + (c.boosts[`pot:${t.id}`] ? 1 : 0);
    return this.resists(t, pot.char) < v;
  }

  private *applyPart(c: Cast, t: Unit, p: TierPart, tier: 1 | 2 | 3): Flow {
    const { u, ab } = c;
    if (p.k === 'text') {
      const f = SCRIPTS[ab.id]?.tierEffect;
      if (f) yield* f(this, u, t, tier, c);
      return;
    }
    if (p.k === 'none' || p.k === 'damage' || t.dead) return;
    if (p.pot && !this.lands(c, t, p.pot)) {
      this.log(`${t.name} resists (${CHAR_NAMES[p.pot.char]} ${t.chars[p.pot.char]}).`, 'plain');
      return;
    }
    if (p.k === 'move') {
      let n = p.n + (p.plus ? u.chars[p.plus] : 0);
      if (ab.id === 'knockback' && u.hero?.classId === 'fury' && u.growth >= 2) n += u.chars.M;
      yield* this.forceMove(u, t, p.how, n, { ab });
    } else if (p.k === 'cond') {
      for (const id of p.ids) {
        if (id === 'grabbed' && (this.grabbing(u) || !this.canWrestle(u, t))) continue;
        const ends = id === 'prone' || id === 'grabbed' ? 'stays' : p.ends;
        this.put(t, { id, src: u.id, ends });
      }
      if (p.cantStand) this.put(t, { id: 'cant_stand', src: u.id, ends: p.ends });
    } else if (p.k === 'weakness') this.put(t, { id: 'damage_weakness', src: u.id, ends: p.ends, n: p.n, ...(p.type ? { type: p.type } : {}) });
    else if (p.k === 'baneNext') this.put(t, { id: p.what === 'strike' ? 'bane_next_strike' : 'bane_next_roll', src: u.id, ends: 'stays' });
  }

  /** After the roll, everything a hero could add to it, in one panel. */
  private *heroBoosts(c: Cast, swings: Map<string, Swing>): Flow {
    const { u, ab } = c;
    const options: BoostOption[] = [];
    const foes = c.targets.filter((t) => t.side !== u.side);
    const hurts = (t: Unit): boolean => (ab.roll?.tiers[(c.tier.get(t.id) as number) - 1] ?? []).some((p) => p.k === 'damage');
    const hi = this.highest(u);
    // Word of Guidance: only worth asking about when it changes the result.
    const guide = this.living('heroes').find((h) => h !== u && h.abilities.some((a) => a.id === 'word_of_guidance') && !h.triggerUsed && this.canTrigger(h) && this.gap(h, u) <= 12 && this.sight(h, u) > 0);
    if (guide && ab.roll?.tiers.some((x) => x.some((p) => p.k === 'damage'))) {
      const better = (add: number): Unit[] =>
        foes.filter((t) => {
          const s = swings.get(t.id) as Swing;
          return DrawSteelBattle.tierOf(c.natural, c.total, net(s.edges.length + add, s.banes.length)) > (c.tier.get(t.id) as number);
        });
      const one = better(1);
      const two = better(2);
      if (one.length) options.push({ id: 'guide', label: 'Word of Guidance', detail: `${guide.name} gives an edge: up one tier`, max: 1, group: 'guide' });
      else if (two.length && guide.resource >= 1) options.push({ id: 'guide2', label: 'Word of Guidance (1 piety)', detail: `${guide.name} gives a double edge: up one tier`, max: 1, group: 'guide' });
    }
    for (const t of foes) {
      const many = foes.length > 1 ? ` on ${t.name}` : '';
      if (u.surges > 0 && hurts(t)) options.push({ id: `surge:${t.id}`, label: `Surges${many}`, detail: `+${hi} damage each`, max: Math.min(3, u.surges), group: 'surge' });
      const pot = (ab.roll?.tiers[(c.tier.get(t.id) as number) - 1] ?? []).find((p) => 'pot' in p && p.pot && this.resists(t, p.pot.char) === this.potencyNumber(u, p.pot));
      if (pot && u.surges >= 2) options.push({ id: `pot:${t.id}`, label: `Make it stick${many}`, detail: `2 surges: ${pot.k === 'cond' ? pot.ids.join(' and ') : 'the effect'} lands`, max: 1, group: `pot` });
      if (this.tokens > 0 && !this.budget.tokenUsed && hurts(t) && this.current?.side === 'heroes') options.push({ id: `token:${t.id}`, label: `Hero token${many}`, detail: `+${2 * hi} damage (${this.tokens} left)`, max: 1, group: 'token', ...(this.tokenMatters(c, t, 2 * hi) ? {} : { minor: true }) });
      const m = this.living('heroes').find((h) => h.marked === t.id && h.resource >= 1 && this.canTrigger(h));
      if (m && hurts(t)) {
        options.push({ id: `mark:dmg:${t.id}`, label: `Mark: +${2 * m.chars.R} damage`, detail: `1 of ${m.name}'s ${m.resource} focus`, max: 1, group: 'mark' });
        if (u.recoveries > 0 && u.stamina < u.max) options.push({ id: `mark:recover:${t.id}`, label: `Mark: ${u.name} spends a Recovery`, detail: `1 of ${m.name}'s ${m.resource} focus`, max: 1, group: 'mark' });
        options.push({ id: `mark:shift:${t.id}`, label: `Mark: ${u.name} shifts ${m.chars.R}`, detail: `1 of ${m.name}'s ${m.resource} focus`, max: 1, group: 'mark' });
        if (m === u && ab.keywords.includes('Melee') && c.mode.get(t.id) === 'melee') options.push({ id: `mark:taunt:${t.id}`, label: 'Mark: taunt', detail: '1 focus', max: 1, group: 'mark' });
      }
      if (u.judged === t.id && u.resource >= 1 && c.mode.get(t.id) === 'melee' && hurts(t) && !this.has(t, 'taunted') && this.canTrigger(u)) options.push({ id: `judge:taunt:${t.id}`, label: 'Judgment: taunt', detail: '1 wrath', max: 1 });
    }
    for (const o of SCRIPTS[ab.id]?.boosts?.(this, u, c) ?? []) options.push(o);
    if (!options.length) return;
    const lines = foes.map((t) => `${foes.length > 1 ? `${t.name}, t` : 'T'}ier ${c.tier.get(t.id)}: ${this.tierText(u, ab, c.tier.get(t.id) as 1 | 2 | 3, c.mode.get(t.id) ?? 'melee', t)}`);
    const a = yield { kind: 'boost', side: u.side, actor: u.id, tag: ab.id, prompt: `${ab.name}: rolled ${c.total}`, detail: lines.join('. '), options };
    const want = 'boost' in a ? a.boost : {};
    const groups = new Set<string>();
    let surgesLeft = u.surges;
    for (const o of options) {
      let v = Math.max(0, Math.min(o.max, Math.floor(want[o.id] ?? 0)));
      if (!v) continue;
      if (o.group && groups.has(o.group)) continue;
      if (o.id.startsWith('surge:')) v = Math.min(v, surgesLeft);
      if (o.id.startsWith('pot:') && surgesLeft < 2) continue;
      if (!v) continue;
      if (o.group) groups.add(o.group);
      if (o.id.startsWith('surge:')) surgesLeft -= v;
      if (o.id.startsWith('pot:')) surgesLeft -= 2;
      if (o.id.startsWith('token:')) {
        this.tokens--;
        this.budget.tokenUsed = true;
      }
      if (o.id.startsWith('mark:')) {
        const m = this.living('heroes').find((h) => h.marked === o.id.split(':')[2]);
        if (m) m.resource--;
      }
      if (o.id.startsWith('judge:')) u.resource--;
      c.boosts[o.id] = v;
    }
    const spent = u.surges - surgesLeft;
    u.surges = surgesLeft;
    if (spent) this.log(`${u.name} spends ${spent} surge${spent === 1 ? '' : 's'}.`, 'info');
    if (guide && (c.boosts['guide'] || c.boosts['guide2'])) {
      guide.triggerUsed = true;
      if (c.boosts['guide2']) guide.resource--;
      for (const t of foes) {
        const s = swings.get(t.id) as Swing;
        c.tier.set(t.id, DrawSteelBattle.tierOf(c.natural, c.total, net(s.edges.length + (c.boosts['guide2'] ? 2 : 1), s.banes.length)));
      }
      this.log(`${guide.name}'s word guides the blow: tier ${[...new Set(foes.map((t) => c.tier.get(t.id)))].join(' and ')}.`, 'good');
    }
  }

  /** A hero token on damage is worth a question only when it would finish the target and nothing else would. */
  private tokenMatters(c: Cast, t: Unit, more: number): boolean {
    const squad = t.squad ? this.squads.get(t.squad) : undefined;
    if (squad) return false;
    const tier = c.tier.get(t.id) as 1 | 2 | 3;
    const mode = c.mode.get(t.id) ?? 'melee';
    const base = (c.ab.roll?.tiers[tier - 1] ?? []).reduce((n, p) => n + (p.k === 'damage' ? this.partDamage(c.u, c.ab, p, tier, mode) : 0), 0);
    const left = t.stamina + t.temp;
    return base < left && base + more >= left;
  }

  private *markSpend(c: Cast): Flow {
    const { u } = c;
    for (const id of Object.keys(c.boosts)) {
      const [kind, what, target] = id.split(':');
      if (kind === 'mark' && what === 'recover') yield* this.recover(u);
      if (kind === 'mark' && what === 'shift') yield* this.shift(u, this.living('heroes').find((h) => h.hero?.classId === 'tactician')?.chars.R ?? 2, `${u.name}: shift`);
      if ((kind === 'mark' || kind === 'judge') && what === 'taunt' && target) this.put(this.unit(target), { id: 'taunted', src: u.id, ends: 'eot' });
    }
  }

  /** The censor can spoil a judged creature's roll. Only asked when it changes something. */
  private *answerFoeRoll(c: Cast, swings: Map<string, Swing>): Flow {
    const h = this.living('heroes').find((x) => x.judged === c.u.id && x.resource >= 1 && this.canTrigger(x) && this.gap(x, c.u) <= 10);
    if (!h) return;
    const worse = c.targets.filter((t) => {
      const s = swings.get(t.id) as Swing;
      return DrawSteelBattle.tierOf(c.natural, c.total, net(s.edges.length, s.banes.length + 1)) < (c.tier.get(t.id) as number);
    });
    if (!worse.length) return;
    if (!(yield* this.offer(h, 'judge_bane', `${c.u.name} rolled ${c.total} against ${worse.map((t) => t.name).join(' and ')}`, 'Judgment: a bane would drop this to the tier below.', 'Impose a bane', '1 wrath'))) return;
    h.resource--;
    for (const t of c.targets) {
      const s = swings.get(t.id) as Swing;
      c.tier.set(t.id, DrawSteelBattle.tierOf(c.natural, c.total, net(s.edges.length, s.banes.length + 1)));
    }
    this.log(`${h.name}'s judgment weighs on ${c.u.name}: tier ${c.tier.get((worse[0] as Unit).id)}.`, 'good');
  }

  /** Things every finished ability sets off. */
  private *afterAbility(c: Cast): Flow {
    const { u, ab } = c;
    if (ab.cost && ab.action !== 'triggered' && u.side === 'heroes')
      for (const h of this.living('heroes'))
        if (h !== u && h.hero?.classId === 'tactician' && !h.round.has('ally_heroic') && this.gap(h, u) <= 10) {
          h.round.add('ally_heroic');
          this.gain(h, 1, 'ally used a heroic ability');
        }
    if (u.hidden) this.reveal(u);
    const usesBody = !!ab.roll && (ab.roll.chars.includes('M') || ab.roll.chars.includes('A') || (ab.roll.flat !== undefined && ab.action !== 'main'));
    if (ab.action === 'main') yield* this.usedMain(u);
    else if (ab.action === 'triggered' || ab.action === 'freeTriggered' || usesBody) yield* this.bleed(u);
  }

  /** Main actions make a bleeding creature bleed, and a judged one suffer. */
  *usedMain(u: Unit): Flow {
    yield* this.bleed(u);
    if (u.dead) return;
    for (const h of this.living('heroes'))
      if (h.judged === u.id && this.sight(h, u) > 0 && this.canTrigger(h)) {
        this.log(`Judgment falls on ${u.name}.`, 'good');
        yield* this.hurt(u, 2 * h.chars.P, { src: h, type: 'holy' });
      }
  }

  *bleed(u: Unit): Flow {
    if (u.dead || !this.has(u, 'bleeding')) return;
    const n = this.rng.die(6) + u.level;
    this.log(`${u.name} bleeds.`, u.side === 'heroes' ? 'bad' : 'good');
    yield* this.hurt(u, n, { pure: true });
  }

  /** A critical hit gives another main action at once. */
  private *critical(u: Unit): Flow {
    if (this.over()) return;
    this.log(`${u.name} gets another main action!`, 'big');
    if (this.current === u) {
      this.budget.main++;
      return;
    }
    if (u.side === 'foes' || this.depth > 2) return;
    // Off turn: just the main action, right now.
    const keep = { budget: this.budget, current: this.current };
    this.current = u;
    this.budget = { ...this.freshBudget(), maneuver: 0, move: 0 };
    this.depth++;
    yield* this.turnLoop(u, true);
    this.depth--;
    this.budget = keep.budget;
    this.current = keep.current;
  }

  // ---------------------------------------------------------------- free strikes

  private freeType(u: Unit): { type?: string } {
    const sig = u.abilities.find((a) => a.signature);
    const t = sig ? this.abilityType(sig) : undefined;
    return t ? { type: t } : {};
  }

  freeStrikeTargets(u: Unit): Unit[] {
    if (u.side === 'heroes') {
      const m = must(ABILITIES, 'melee_weapon_free_strike', 'ability');
      const r = this.rangedFree(u);
      return this.enemies(u).filter((t) => !t.hidden && this.sight(u, t) > 0 && (this.modeFor(u, m, t) || this.modeFor(u, r, t)));
    }
    return this.enemies(u).filter((t) => !t.hidden && this.sight(u, t) > 0 && this.gap(u, t) <= this.freeReach(u));
  }

  freeReach(u: Unit): number {
    const sig = u.abilities.find((a) => a.signature);
    return Math.max(5, sig?.distance.ranged ? this.distanceOf(u, sig, 'ranged') : 0);
  }

  /** Conduits and elementalists have a better ranged free strike from their class. */
  rangedFree(u: Unit): Ability {
    return u.abilities.find((a) => a.id === 'ray_of_wrath' || a.id === 'hurl_element') ?? must(ABILITIES, 'ranged_weapon_free_strike', 'ability');
  }

  /** A free strike: heroes roll, creatures on the other side deal a flat amount. */
  *freeStrike(u: Unit, o: { only?: string[]; prompt?: string; optional?: boolean; auto?: boolean; edge?: string }): Flow<Unit | null> {
    let list = this.freeStrikeTargets(u);
    if (o.only) list = list.filter((t) => o.only?.includes(t.id));
    if (!list.length) return null;
    if (u.side === 'foes') {
      const got = list.length === 1 ? [list[0] as Unit] : yield* this.pickUnits(u, 'free_strike', 'Free strike', list.map((t) => ({ id: t.id })), 1, 1, false);
      const t = got?.[0];
      if (!t) return null;
      this.log(`${u.name} makes a free strike.`, 'bad');
      this.emit({ t: 'strike', id: u.id, targets: [t.id], style: this.gap(u, t) <= 1 ? 'melee' : 'ranged' });
      yield* this.hurt(t, u.freeStrike, { src: u, ...this.freeType(u) });
      return t;
    }
    const melee = must(ABILITIES, 'melee_weapon_free_strike', 'ability');
    const ranged = this.rangedFree(u);
    const optionFor = (t: Unit): Ability => (this.gap(u, t) <= 1 ? melee : ranged);
    let t: Unit | undefined;
    if (o.auto && list.length === 1 && !this.has(u, 'bleeding')) t = list[0];
    else {
      const got = yield* this.pickUnits(u, 'free_strike', o.prompt ?? 'Free strike', list.map((x) => this.targetOption(u, optionFor(x), x)), o.optional ? 0 : 1, 1, !!o.optional);
      t = got?.[0];
    }
    if (!t) return null;
    const ab = { ...optionFor(t), action: 'main' as ActionType };
    const c: Cast = {
      u, ab, opts: { free: true, ...(o.edge ? { extraEdge: o.edge } : {}) }, targets: [t], mode: new Map([[t.id, this.gap(u, t) <= 1 ? 'melee' : 'ranged']]), natural: 0, total: 0, tier: new Map(), dealt: new Map(), pot: new Map(), boosts: {}, extra: new Map(), cost: 0, notes: {},
    };
    if (ab.id === 'hurl_element') c.damageType = 'fire';
    yield* this.resolve(c);
    return t;
  }

  // ---------------------------------------------------------------- a hero's turn

  private *gainAtStart(u: Unit): Flow {
    const cls = u.hero?.classId;
    if (cls === 'fury') this.gain(u, this.d3());
    else if (cls === 'shadow') this.gain(u, this.d3());
    else if (cls === 'conduit') yield* this.pray(u);
    else if (cls === 'elementalist') {
      const held = u.persist.reduce((s, p) => s + p.value, 0);
      this.gain(u, Math.max(0, 2 - held), held ? 'less for the spells you keep up' : '');
    } else this.gain(u, 2);
    u.growth = u.resource;
    // Kept-up spells
    for (const p of [...u.persist]) {
      if (u.dead) break;
      const f = SCRIPTS[p.ability]?.persist;
      if (f) yield* f(this, u, p);
    }
    // My Life for Yours can be used as somebody's turn starts.
    yield* this.lifeForLife(u);
  }

  *pray(u: Unit): Flow {
    const pick = yield* this.choose(u, 'pray', `${u.name}: pray for more piety?`, 'Roll 1d3. Without prayer you gain that much. With prayer: 1 gives 2 piety but hurts you for 1d6+1, 2 gives 3 piety, 3 gives 5 piety and a blessing.', [
      { id: 'no', label: 'No prayer', detail: 'Gain 1d3' },
      { id: 'yes', label: 'Pray', detail: 'More piety, some risk' },
    ]);
    const r = this.d3();
    if (pick !== 'yes') return this.gain(u, r);
    this.log(`${u.name} prays: ${r}.`, 'roll');
    this.gain(u, r + (r === 3 ? 2 : 1), 'prayer');
    if (r === 1) {
      this.log('The gods are annoyed.', 'bad');
      yield* this.hurt(u, this.rng.die(6) + u.level, { pure: true, type: 'psychic' });
    }
    if (r === 3) {
      const near = [u, ...this.allies(u).filter((a) => this.gap(u, a) <= 10)];
      const b = yield* this.choose(u, 'blessing', 'The gods answer. Choose a blessing', '', [
        { id: 'war', label: 'War: 2 surges each', detail: 'Up to three allies within 10 squares' },
        { id: 'life', label: 'Life: spend a Recovery', detail: 'You or one ally within 10 squares' },
        { id: 'shield', label: `Life: ${2 * u.chars.I} temporary Stamina`, detail: 'You or one ally within 10 squares' },
        { id: 'free', label: 'Life: end an effect', detail: 'You or one ally within 10 squares' },
      ]);
      if (b === 'war') {
        const got = yield* this.pickUnits(u, 'bless_war', 'Who gains 2 surges? (up to three)', near.map((a) => ({ id: a.id })), 1, 3, false);
        for (const a of got ?? []) this.addSurges(a, 2);
      } else {
        const list = b === 'free' ? near.filter((a) => this.endable(a).length || this.has(a, 'prone')) : near;
        const got = yield* this.pickUnits(u, `bless_${b}`, 'Who receives the blessing?', list.map((a) => ({ id: a.id })), 1, 1, false);
        const a = got?.[0];
        if (a && b === 'life') yield* this.recover(a);
        if (a && b === 'shield') this.addTemp(a, 2 * u.chars.I);
        if (a && b === 'free') yield* this.endOne(a);
      }
    }
  }

  /** The censor's My Life for Yours: when a hero starts their turn hurt, or right after they take damage. */
  *lifeForLife(t: Unit): Flow {
    if (t.dead || t.side !== 'heroes') return;
    const missing = t.max - t.stamina;
    const c = this.living('heroes').find((h) => h.abilities.some((a) => a.id === 'my_life_for_yours') && !h.triggerUsed && this.canTrigger(h) && h.recoveries > 0 && (h === t || (this.gap(h, t) <= 10 && this.sight(h, t) > 0)));
    if (!c || missing < c.recoveryValue || !(this.winded(t) || this.dying(t))) return;
    if (!(yield* this.offer(c, 'my_life', `${t.name} is ${this.dying(t) ? 'dying' : 'winded'}. ${c.name}: My Life for Yours?`, `Spend one of your ${c.recoveries} Recoveries: ${t.name} regains ${c.recoveryValue} Stamina.`, 'Heal them', 'Triggered action'))) return;
    c.triggerUsed = true;
    c.recoveries--;
    this.log(`${c.name} gives ${t.name} strength.`, 'good');
    yield* this.healBy(t, c.recoveryValue);
    const free = this.endable(t);
    if (c.resource >= 1 && (free.length || this.has(t, 'prone'))) {
      if (yield* this.offer(c, 'my_life_free', `Also end an effect on ${t.name}?`, '', 'Yes', '1 wrath')) {
        c.resource--;
        yield* this.endOne(t);
      }
    }
  }

  /** What the hero can still do, and at what price: "main", "maneuver", or both used up. */
  private slotFor(a: ActionType): 'main' | 'maneuver' | 'free' | null {
    const b = this.budget;
    if (a === 'main') return b.main > 0 ? 'main' : null;
    if (a === 'maneuver') return b.maneuver > 0 ? 'maneuver' : b.main > 0 ? 'main' : null;
    return 'free';
  }

  private spend(u: Unit, slot: 'main' | 'maneuver' | 'free'): void {
    if (slot === 'main') this.budget.main--;
    if (slot === 'maneuver') this.budget.maneuver--;
    if (this.has(u, 'dazed') && slot !== 'free') this.endDazedTurn();
  }
  private endDazedTurn(): void {
    this.budget.main = 0;
    this.budget.maneuver = 0;
    this.budget.move = 0;
    this.budget.dazedDone = true;
  }

  /** The menu for whoever is acting. The tactics use the same list for creatures on the other side. */
  actionList(u: Unit): Array<ActionView & { ab?: Ability; run: () => Flow<boolean> }> {
    const out: Array<ActionView & { ab?: Ability; run: () => Flow<boolean> }> = [];
    const b = this.budget;
    const self = this;
    const res = u.side === 'heroes' ? u.resource : this.malice;
    const resName = u.side === 'heroes' ? u.resourceName : 'malice';
    const add = (ab: Ability, extra: Partial<ActionView> = {}): void => {
      const script = SCRIPTS[ab.id];
      const slot = this.slotFor(ab.action);
      const cost = this.costOf(u, ab);
      const area = !!(ab.distance.burst || ab.distance.cube || ab.distance.line);
      const canHit = area || ab.target.who === 'self' || ab.target.who === 'ally' ? [] : this.legalTargets(u, ab).map((t) => t.id);
      let why = slot === null ? 'Already used this turn' : cost > res ? `Needs ${cost} ${resName}` : script?.why?.(this, u);
      if (!why && !script?.custom) {
        if (area && !this.areas(u, ab).some((x) => x.hits.length)) why = 'Nobody in reach';
        else if (!area && ab.target.who !== 'self' && !this.legalTargets(u, ab).length) why = 'No target in reach';
      }
      out.push({
        id: ab.id,
        name: ab.name,
        slot: ab.action === 'main' ? 'main' : ab.action === 'maneuver' ? 'maneuver' : 'free',
        ...(cost ? { cost: `${cost} ${resName}` } : {}),
        range: `${ab.distanceText}. ${ab.targetText}`,
        text: this.describe(u, ab),
        enabled: !why,
        ...(why ? { why } : {}),
        canHit,
        aim: area || ab.target.who !== 'self',
        tags: [...(ab.signature ? ['signature'] : []), ...(ab.cost ? ['heroic'] : []), ...(slot === 'main' && ab.action === 'maneuver' ? ['uses main'] : [])],
        ...extra,
        ab,
        run: function* (): Flow<boolean> {
          const s = self.slotFor(ab.action);
          if (!s) return false;
          const ok = yield* self.use(u, ab);
          if (ok) self.spend(u, s);
          if (ok && s === 'main') self.budget.didMain = true;
          return ok;
        },
      });
    };
    for (const ab of u.abilities) if (ab.action === 'main' || ab.action === 'maneuver' || ab.action === 'freeManeuver') add(ab, ab.signature ? { quick: SCRIPTS[ab.id]?.quick ?? 5 } : {});

    const plain = (id: string, name: string, slot: 'main' | 'maneuver' | 'move', text: string, ok: string | undefined, run: () => Flow<boolean>, more: Partial<ActionView> = {}): void => {
      const s = slot === 'move' ? (b.move > 0 || b.main > 0 ? 'move' : null) : this.slotFor(slot);
      const why = s === null ? 'Already used this turn' : ok;
      out.push({
        id, name, slot, text: [text], enabled: !why, ...(why ? { why } : {}), ...more,
        tags: ['basic', ...(slot === 'maneuver' && s === 'main' ? ['uses main'] : [])],
        run: function* (): Flow<boolean> {
          const done = yield* run();
          if (done && s && s !== 'move') {
            self.spend(u, s);
            if (s === 'main') {
              self.budget.didMain = true;
              yield* self.usedMain(u);
            }
          }
          return done;
        },
      });
    };

    // Free strikes and charging
    if (u.side === 'heroes') {
      const canFree = this.freeStrikeTargets(u);
      out.push({
        id: 'free_strike', name: 'Free strike', slot: 'main', aim: true, text: ['A plain attack with whatever is at hand, up close or at range.'], canHit: canFree.map((t) => t.id), tags: ['basic'], quick: 1,
        enabled: b.main > 0 && canFree.length > 0, ...(b.main <= 0 ? { why: 'Already used this turn' } : !canFree.length ? { why: 'No target in reach' } : {}),
        run: function* (): Flow<boolean> {
          const t = yield* self.freeStrike(u, { optional: true });
          if (!t) return false;
          self.spend(u, 'main');
          self.budget.didMain = true;
          return true;
        },
      });
    }
    const chargeable = this.chargeOptions(u);
    out.push({
      id: 'charge', name: 'Charge', slot: 'main', aim: true, text: [`Move up to ${this.speed(u)} squares in a straight line, then strike.`], tags: ['basic'], canHit: [...chargeable.keys()],
      enabled: b.main > 0 && chargeable.size > 0, ...(b.main <= 0 ? { why: 'Already used this turn' } : !chargeable.size ? { why: 'No clear line to an enemy' } : {}),
      run: function* (): Flow<boolean> {
        return yield* self.charge(u);
      },
    });

    // Maneuvers everybody has
    for (const id of ['grab', 'knockback'] as const) if (id === 'grab' ? !this.grabbing(u) : !this.has(u, 'grabbed')) add(must(ABILITIES, id, 'ability'), { tags: ['basic'] });
    if (this.has(u, 'grabbed')) add(must(ABILITIES, 'escape_grab', 'ability'), { tags: ['basic'] });
    if (u.side === 'heroes')
      plain('catch_breath', 'Catch Breath', 'maneuver', `Spend a Recovery to regain ${u.recoveryValue} Stamina. ${u.recoveries} left.`, this.dying(u) ? "You can't while dying: an ally has to help" : u.recoveries <= 0 ? 'No Recoveries left' : u.stamina >= u.max ? 'Already at full Stamina' : undefined, function* () {
        yield* self.recover(u);
        if (self.feature(u, 'glowing_recovery'))
          while (u.recoveries > 0 && u.stamina < u.max && (yield* self.offer(u, 'more_recovery', `Spend another Recovery? (${u.recoveries} left)`, `${u.name} has ${u.stamina} of ${u.max} Stamina.`, 'Yes'))) yield* self.recover(u);
        return true;
      });
    const standWhy = !this.has(u, 'prone') ? undefined : this.has(u, 'cant_stand') || this.has(u, 'restrained') ? 'Pinned down' : undefined;
    if (this.has(u, 'prone'))
      plain('stand_up', 'Stand Up', 'maneuver', 'Get back on your feet.', standWhy, function* () {
        u.effects = u.effects.filter((e) => e.id !== 'prone');
        self.log(`${u.name} stands up.`, 'plain');
        self.emit({ t: 'status', id: u.id, text: 'up', good: true });
        return true;
      });
    if (u.side === 'heroes') {
      const downed = this.allies(u).filter((a) => this.gap(u, a) <= 1 && this.has(a, 'prone') && !this.has(a, 'cant_stand') && !this.has(a, 'restrained'));
      if (downed.length)
        plain('help_up', 'Help Up', 'maneuver', 'Get an ally next to you back on their feet.', undefined, function* () {
          const got = yield* self.pickUnits(u, 'help_up', 'Who do you help up?', downed.map((a) => ({ id: a.id })), 1, 1, true);
          const a = got?.[0];
          if (!a) return false;
          a.effects = a.effects.filter((e) => e.id !== 'prone');
          self.log(`${u.name} helps ${a.name} up.`, 'good');
          return true;
        }, { aim: true });
      const near = this.enemies(u).filter((e) => this.gap(u, e) <= 1 && !e.hidden);
      plain('aid_attack', 'Aid Attack', 'maneuver', 'Pick an enemy next to you. The next ally to roll against it before your next turn gets an edge.', near.length ? undefined : 'No enemy next to you', function* () {
        const got = yield* self.pickUnits(u, 'aid_attack', 'Aid attacks against whom?', near.map((e) => ({ id: e.id })), 1, 1, true);
        const e = got?.[0];
        if (!e) return false;
        self.put(e, { id: 'aided', src: u.id, ends: 'srcStart' });
        self.log(`${u.name} opens up ${e.name}'s guard.`, 'good');
        return true;
      }, { aim: true });
      plain('hide', 'Hide', 'maneuver', "Hide from enemies that can't see you clearly. While hidden you can't be targeted, and your next attack has an edge.", this.canHide(u, false), function* () {
        self.hide(u);
        return true;
      });
      const patients = this.living('heroes').filter((a) => a !== u && this.gap(u, a) <= 1 && ((a.recoveries > 0 && a.stamina < a.max) || a.effects.some((e) => e.ends === 'save')));
      plain('heal', 'Heal', 'main', 'An ally next to you spends a Recovery, or rolls to shake off an effect.', patients.length ? undefined : 'No hurt ally next to you', function* () {
        const got = yield* self.pickUnits(u, 'heal', 'Who do you help?', patients.map((a) => ({ id: a.id, notes: [`${a.stamina} of ${a.max} Stamina, ${a.recoveries} Recoveries`] })), 1, 1, true);
        const a = got?.[0];
        if (!a) return false;
        const saves = a.effects.filter((e) => e.ends === 'save');
        const heal = a.recoveries > 0 && a.stamina < a.max;
        const how = saves.length && heal ? yield* self.choose(u, 'heal_how', `Help ${a.name} how?`, '', [{ id: 'recover', label: 'Spend a Recovery' }, ...saves.map((e, i) => ({ id: `s${i}`, label: `Save against ${self.effectName(e)}` }))]) : saves.length ? 's0' : 'recover';
        if (how === 'recover') yield* self.recover(a);
        else yield* self.save(a, saves[Number(how.slice(1))] as Effect);
        return true;
      }, { aim: true });
      plain('defend', 'Defend', 'main', 'Attacks against you have a double bane until your next turn.', this.living().some((x) => x.effects.some((e) => e.id === 'taunted' && e.src === u.id)) ? "No benefit while you're taunting someone" : undefined, function* () {
        self.put(u, { id: 'defending', src: u.id, ends: 'srcStart' });
        self.log(`${u.name} defends.`, 'good');
        return true;
      });
    }
    // Moves
    const shifts = this.shiftCells(u, u.disengage);
    plain('disengage', 'Disengage', 'move', `Shift ${u.disengage} square${u.disengage === 1 ? '' : 's'} without giving anyone a free swing.${b.move > 0 ? '' : ' Uses your main action.'}`, b.left > 0 ? 'You are already moving' : shifts.length ? undefined : "You can't shift from here", function* () {
      const moved = yield* self.shift(u, u.disengage, `Disengage: shift up to ${u.disengage}`);
      if (!moved) return false;
      if (self.budget.move > 0) self.budget.move--;
      else self.budget.main--;
      u.turn.add('moved');
      if (self.has(u, 'dazed')) self.endDazedTurn();
      return true;
    }, { aim: true });
    if (b.move <= 0 && b.left <= 0) {
      const why = b.main <= 0 ? 'Already used this turn' : this.speed(u) <= 0 ? "You can't move" : undefined;
      out.push({
        id: 'extra_move', name: 'Move again', slot: 'main', text: [`Give up your main action to move ${this.speed(u)} more squares.`], tags: ['basic'], enabled: !why, ...(why ? { why } : {}),
        // eslint-disable-next-line require-yield
        run: function* (): Flow<boolean> {
          self.budget.main--;
          self.budget.move++;
          self.log(`${u.name} gives up an attack to keep moving.`, 'plain');
          return true;
        },
      });
    }
    if (u.side === 'heroes' && this.tokens > 0 && !b.tokenUsed) {
      if (this.tokens >= 2 && u.stamina < u.max)
        out.push({
          id: 'token_heal', name: 'Rally', slot: 'free', cost: '2 hero tokens', text: [`Regain ${u.recoveryValue} Stamina without spending a Recovery.`], enabled: true, tags: ['basic'],
          run: function* (): Flow<boolean> {
            self.tokens -= 2;
            self.budget.tokenUsed = true;
            self.log(`${u.name} rallies. ${self.tokens} hero tokens left.`, 'good');
            yield* self.healBy(u, u.recoveryValue);
            return true;
          },
        });
    }
    return out;
  }

  /** Rules text for the info panel, with the numbers this creature really gets. */
  describe(u: Unit, ab: Ability): string[] {
    const out: string[] = [];
    if (ab.roll) {
      const mode: Mode = ab.distance.burst || ab.distance.cube || ab.distance.line ? 'area' : ab.distance.melee ? 'melee' : 'ranged';
      const b = this.rollBonus(u, ab);
      out.push(`Roll 2d10 ${b < 0 ? '-' : '+'} ${Math.abs(b)}`);
      const names = ['11 or less', '12 to 16', '17 or more'];
      ([1, 2, 3] as const).forEach((t) => out.push(`${names[t - 1]}: ${this.tierText(u, ab, t, mode)}`));
    }
    for (const e of ab.effects) out.push(`${e.cost ? `${e.cost}: ` : e.name ? `${e.name}: ` : ''}${e.text}`);
    if (ab.trigger) out.unshift(`When: ${ab.trigger}`);
    return out;
  }

  canHide(u: Unit, evenObserved: boolean): string | undefined {
    if (u.hidden) return 'Already hidden';
    const foes = this.enemies(u);
    if (!foes.every((e) => this.sight(e, u) < 2)) return 'You need cover from every enemy';
    if (!evenObserved && foes.some((e) => this.sight(e, u) > 0)) return 'An enemy can still see you';
    return undefined;
  }
  hide(u: Unit): void {
    u.hidden = true;
    this.log(`${u.name} vanishes from sight.`, 'good');
    this.emit({ t: 'status', id: u.id, text: 'hidden', good: true });
  }

  /** Enemies u could reach with a charge, and the path to each. */
  chargeOptions(u: Unit): Map<string, Pt[]> {
    const out = new Map<string, Pt[]>();
    const sp = this.speed(u);
    if (sp <= 0 || this.has(u, 'prone')) return out;
    const reach = this.chargeReach(u);
    for (const d of DIRS) {
      let p = u.pos;
      const path: Pt[] = [];
      for (let i = 0; i < sp; i++) {
        const q = { x: p.x + d.x, y: p.y + d.y };
        const c = this.stepCost(u, p, q, false);
        if (c !== 1) break; // no difficult terrain, no enemies' squares
        path.push(q);
        p = q;
        if (!this.canStand(u, q)) continue;
        for (const e of this.enemies(u)) {
          if (e.hidden || this.gap(u, e) <= 1) continue;
          if (gap(q, u.n, e.pos, e.n) <= reach && this.grid.sight(q, u.n, e.pos, e.n) > 0 && (!out.has(e.id) || (out.get(e.id) as Pt[]).length > path.length)) out.set(e.id, [...path]);
        }
      }
    }
    return out;
  }
  private chargeReach(u: Unit): number {
    return Math.max(1, ...u.abilities.filter((a) => a.keywords.includes('Charge')).map((a) => a.distance.melee ?? 1));
  }

  *charge(u: Unit): Flow<boolean> {
    const opts = this.chargeOptions(u);
    const list = [...opts.keys()].map((id) => this.unit(id));
    if (!list.length) return false;
    const strike = u.abilities.find((a) => a.keywords.includes('Charge')) ?? must(ABILITIES, 'melee_weapon_free_strike', 'ability');
    const got = yield* this.pickUnits(u, 'charge', 'Charge whom?', list.map((t) => ({ id: t.id })), 1, 1, true);
    const t = got?.[0];
    if (!t) return false;
    this.log(`${u.name} charges!`, 'plain');
    this.spend(u, 'main');
    this.budget.didMain = true;
    u.turn.add('moved');
    yield* this.walk(u, opts.get(t.id) as Pt[], false);
    if (u.dead || t.dead || this.gap(u, t) > 1) return true;
    const c: Cast = { u, ab: strike, opts: { free: true }, targets: [t], mode: new Map([[t.id, 'melee']]), natural: 0, total: 0, tier: new Map(), dealt: new Map(), pot: new Map(), boosts: {}, extra: new Map(), cost: 0, notes: {} };
    yield* this.resolve(c);
    return true;
  }

  /** The turn itself: move, act, in any order, until there is nothing left or the player ends it. */
  *turnLoop(u: Unit, mainOnly = false): Flow {
    for (let guard = 0; guard < 60; guard++) {
      if (u.dead || this.over()) return;
      const b = this.budget;
      const list = this.actionList(u).filter((a) => !mainOnly || a.slot === 'main');
      const moveNow = b.left > 0 ? b.left : b.move > 0 ? this.speed(u) : 0;
      const moves = this.moves(u, moveNow);
      const useful = list.some((a) => a.enabled && a.slot !== 'free') || moves.length > 0;
      if (!useful) return;
      const d: Decision = {
        kind: 'turn',
        side: u.side,
        actor: u.id,
        tag: mainOnly ? 'extra_main' : 'turn',
        prompt: mainOnly ? `${u.name}: extra main action` : `${u.name}'s turn`,
        actions: list.map(({ run: _r, ab: _a, ...v }) => v),
        moves,
        moveLeft: moveNow,
        budget: [
          { label: 'Move', left: b.move > 0 || b.left > 0 },
          { label: 'Maneuver', left: b.maneuver > 0 },
          { label: 'Main', left: b.main > 0 },
        ],
      };
      const a = yield d;
      if ('end' in a) return;
      if ('move' in a) {
        const m = moves.find((x) => x.x === a.move.x && x.y === a.move.y);
        if (!m) continue;
        if (b.left <= 0) {
          b.move--;
          b.left = this.speed(u);
        }
        u.turn.add('moved');
        const before = b.left;
        const steps = yield* this.walk(u, m.path, false);
        b.left = Math.max(0, before - (steps === m.path.length ? m.cost : before));
        if (this.has(u, 'dazed')) {
          const left = b.left;
          this.endDazedTurn();
          b.left = left;
        }
      } else if ('action' in a) {
        const act = list.find((x) => x.id === a.action);
        if (!act?.enabled) continue;
        yield* act.run();
        // Dragging a held creature or being slowed can cut a move short.
        b.left = Math.min(b.left, this.speed(u));
      }
    }
  }

  // ---------------------------------------------------------------- the other side's turns

  private *foeTurn(u: Unit): Flow {
    yield* this.startTurn(u);
    this.log(`${u.name} acts.`, 'plain');
    yield* this.maliceFeature(u);
    if (!u.dead) yield* this.turnLoop(u);
    yield* this.endTurn(u);
  }

  /** Goblin Malice: at the start of a goblin's turn the enemy can spend Malice on one feature for the whole band. */
  private *maliceFeature(u: Unit): Flow {
    if (!u.monster?.keywords.includes('Goblin') || u.round.has('band')) return;
    if (this.units.some((x) => x.round.has('band'))) return;
    const options: ChoiceOption[] = [{ id: 'no', label: 'Nothing' }];
    if (this.malice >= 3) options.push({ id: 'goblin_mode', label: 'Goblin Mode' });
    if (this.malice >= 5) options.push({ id: 'tiny_stabs', label: 'Tiny Stabs' });
    if (options.length === 1) return;
    const pick = yield* this.choose(u, 'malice', 'Spend Malice?', `${this.malice} Malice`, options);
    if (pick === 'goblin_mode') {
      this.malice -= 3;
      u.round.add('band');
      this.log('Goblin Mode! Every goblin gets 2 faster this round.', 'bad');
      for (const g of this.living('foes')) g.effects.push({ id: 'speed_bonus', ends: 'round', n: 2 });
    } else if (pick === 'tiny_stabs') {
      this.malice -= 5;
      u.round.add('band');
      this.log('Tiny Stabs! Every hero takes 1 damage for each goblin next to them.', 'bad');
      for (const h of this.living('heroes')) {
        const n = this.enemies(h).filter((g) => this.gap(h, g) <= 1).length;
        if (n) yield* this.hurt(h, n, { src: u });
      }
    }
  }

  /** Minions act together: each one moves, then they make one roll for the whole squad. */
  private *squadTurn(id: string): Flow {
    const squad = this.squads.get(id) as Squad;
    const all = this.units.filter((u) => u.squad === id && !u.dead && !u.acted);
    const lead = all[0];
    if (!lead) return;
    yield* this.startTurn(lead);
    this.log(`The ${squad.label} act.`, 'plain');
    const sig = lead.abilities.find((a) => a.signature) as Ability;
    const free = new Set<string>();
    for (const u of all) {
      if (u.dead) continue;
      if (this.has(u, 'prone') && !this.has(u, 'cant_stand') && !this.has(u, 'restrained')) {
        u.effects = u.effects.filter((e) => e.id !== 'prone');
        this.log(`${u.name} stands up.`, 'plain');
        free.add(u.id); // standing took its maneuver, so it can't join the attack
      }
      const dazed = !!this.has(u, 'dazed');
      for (let i = 0; i < 2; i++) {
        if (u.dead || (i === 1 && (free.has(u.id) || dazed || this.legalTargets(u, sig).length))) break;
        const moves = this.moves(u, this.speed(u));
        if (!moves.length) break;
        const c = yield* this.pickCell(u, i === 0 ? 'minion_move' : 'minion_move_again', `${u.name} moves`, moves.map((m) => ({ x: m.x, y: m.y, ...(m.warn ? { note: m.warn, bad: true } : {}) })), { skip: true });
        if (typeof c !== 'object' || !('x' in c)) break;
        const m = moves.find((x) => x.x === c.x && x.y === c.y);
        if (!m) break;
        u.turn.add('moved');
        yield* this.walk(u, m.path, false);
        if (i === 1 || dazed) free.add(u.id);
      }
    }
    for (let attacks = 1; attacks > 0; attacks--) {
      const by = new Map<string, Unit[]>();
      for (const u of all) {
        if (u.dead || free.has(u.id)) continue;
        const legal = this.legalTargets(u, sig).filter((t) => (by.get(t.id)?.length ?? 0) < 3);
        if (!legal.length) continue;
        const got = yield* this.pickUnits(u, 'minion_target', `${u.name}: target`, legal.map((t) => this.targetOption(u, sig, t)), 0, 1, true);
        const t = got?.[0];
        if (t) by.set(t.id, [...(by.get(t.id) ?? []), u]);
      }
      if (!by.size) break;
      if ((yield* this.squadStrike(squad, sig, by)) && !this.over()) attacks++;
    }
    for (const u of all) {
      if (!u.dead) {
        u.effects = u.effects.filter((e) => e.ends !== 'eot' && e.ends !== 'turn');
        for (const e of [...u.effects].filter((x) => x.ends === 'save')) yield* this.save(u, e);
      }
      u.acted = true;
    }
    this.current = null;
  }

  /** One roll for the squad. Extra minions on the same target add their free strike damage. */
  private *squadStrike(squad: Squad, sig: Ability, by: Map<string, Unit[]>): Flow<boolean> {
    const dice = this.rng.dice(2, 10);
    const natural = (dice[0] ?? 0) + (dice[1] ?? 0);
    const lead = [...by.values()][0]?.[0] as Unit;
    const bonus = this.rollBonus(lead, sig);
    this.log(`${squad.label} use ${sig.name}: ${dice.join(' + ')} + ${bonus} = ${natural + bonus}.`, 'roll');
    this.emit({ t: 'roll', id: lead.id, dice, bonus, total: natural + bonus, label: sig.name, crit: natural >= 19 });
    const casts: Array<{ c: Cast; t: Unit; crew: Unit[] }> = [];
    for (const [tid, crew] of by) {
      const t = this.unit(tid);
      // The minion with the best chance leads the strike on each target.
      const ranked = crew.map((u) => ({ u, s: this.swing(u, t, sig, this.modeFor(u, sig, t) ?? 'melee') })).sort((a, b) => b.s.net - a.s.net);
      const top = ranked[0] as { u: Unit; s: Swing };
      const c: Cast = {
        u: top.u, ab: sig, opts: { free: true }, targets: [t], mode: new Map([[tid, this.modeFor(top.u, sig, t) ?? 'melee']]), natural, total: natural + bonus, tier: new Map([[tid, DrawSteelBattle.tierOf(natural, natural + bonus, top.s.net)]]), dealt: new Map(), pot: new Map(), boosts: {}, extra: new Map(), cost: 0, notes: {},
      };
      for (const u of crew) u.effects = u.effects.filter((e) => e.id !== 'bane_next_roll' && e.id !== 'bane_next_strike');
      yield* this.answerFoeRoll(c, new Map([[tid, top.s]]));
      casts.push({ c, t, crew });
    }
    for (const { c, t, crew } of casts) {
      if (t.dead) continue;
      const u = c.u;
      const tier = c.tier.get(t.id) as 1 | 2 | 3;
      const mode = c.mode.get(t.id) as Mode;
      for (const x of crew) this.emit({ t: 'strike', id: x.id, targets: [t.id], style: mode === 'ranged' ? 'ranged' : 'melee' });
      const parts = sig.roll?.tiers[tier - 1] ?? [];
      const type = this.abilityType(sig);
      const extra = (crew.length - 1) * u.freeStrike;
      const dmg = parts.reduce((s, p) => s + (p.k === 'damage' ? this.partDamage(u, sig, p, tier, mode) : 0), 0) + extra;
      yield* this.hurt(t, dmg, { src: u, cast: c, ...(type ? { type } : {}) });
      for (const p of parts) if (p.k !== 'damage') yield* this.applyPart(c, t, p, tier);
      const conf = c.notes['confusion'];
      if (typeof conf === 'string' && !this.unit(conf).dead) yield* this.teleport(this.unit(conf), 4, 'In All This Confusion: teleport up to 4 squares');
    }
    for (const crew of by.values()) for (const u of crew) if (this.has(u, 'bleeding') || this.living('heroes').some((h) => h.judged === u.id)) yield* this.usedMain(u);
    return natural >= 19;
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
    if (!u || !t || t.dead || t.hidden || t.side === u.side || this.budget.main <= 0) return null;
    const list = this.actionList(u).filter((a) => a.quick !== undefined).sort((a, b) => (b.quick as number) - (a.quick as number));
    for (const a of list) if (a.enabled && a.canHit?.includes(t.id)) return { action: a.id, name: a.name, target: a.ab ? this.targetOption(u, a.ab, t) : { id: t.id } };
    const b = this.budget;
    const moves = this.moves(u, b.left > 0 ? b.left : b.move > 0 ? this.speed(u) : 0);
    for (const a of list) {
      const ab = a.ab;
      if (!ab || (ab.distance.burst ?? ab.distance.cube ?? ab.distance.line)) continue;
      if (a.why && a.why !== 'No target in reach') continue;
      let best: { m: MoveOption; score: number } | null = null;
      for (const m of moves) {
        const sight = this.grid.sight(m, u.n, t.pos, t.n);
        const mode = this.modeFor(u, ab, t, m);
        if (!sight || !mode) continue;
        const net = this.swing(u, t, ab, mode, m).net;
        const score = m.cost - 3 * net + (m.warn ? 50 : 0) + (mode === 'ranged' && this.enemies(u).some((e) => gap(m, u.n, e.pos, e.n) <= 1) ? 4 : 0);
        if (!best || score < best.score) best = { m, score };
      }
      if (best) return { action: a.id, name: a.name, move: best.m, target: this.targetOption(u, ab, t, best.m) };
    }
    const charge = this.actionList(u).find((a) => a.id === 'charge' && a.enabled && a.canHit?.includes(t.id));
    return charge ? { action: 'charge', name: 'Charge', target: { id: t.id } } : null;
  }

  view(): BattleView {
    const zones: ZoneView[] = this.zones.map((z) => ({ cells: [...z.cells].map((k) => ({ x: k % 1024, y: Math.floor(k / 1024) })), color: z.color, name: z.name, text: z.text }));
    return {
      round: this.round,
      terrain: Array.from({ length: this.grid.h }, (_, y) => Array.from({ length: this.grid.w }, (_, x) => this.grid.at(x, y))),
      units: this.units.map((u) => this.unitView(u)),
      zones,
      counters: [
        { name: 'Hero tokens', value: String(this.tokens), text: 'Shared by the party. Spend 1 for extra damage or to shake off an effect, or 2 to regain Stamina. One use a turn.' },
        { name: 'Malice', value: String(this.malice), text: "The enemy's resource. It grows every round and pays for their strongest attacks." },
      ],
    };
  }

  private unitView(u: Unit): UnitView {
    const squad = u.squad ? this.squads.get(u.squad) : undefined;
    const statuses: StatusView[] = [];
    const say = (e: Effect): string => (e.ends === 'save' ? ' Ends on a save.' : e.ends === 'eot' ? ' Lasts until the end of their next turn.' : '');
    for (const e of u.effects) {
      const c = CONDITION_TEXT.get(e.id);
      if (c) statuses.push({ name: c.name, text: `${c.text}${say(e)}` });
      else if (e.id === 'cant_stand') statuses.push({ name: 'Pinned down', text: `Can't stand up.${say(e)}` });
      else if (e.id === 'damage_weakness') statuses.push({ name: `Weakness ${e.n}`, text: `Takes ${e.n} extra damage each time.${say(e)}` });
      else if (e.id === 'violence') statuses.push({ name: 'Violence punished', text: `Takes 1d10 lightning damage the first time each turn it hurts another creature.${say(e)}` });
      else if (e.id === 'defending') statuses.push({ name: 'Defending', text: 'Attacks against them have a double bane.', good: true });
      else if (e.id === 'aided') statuses.push({ name: 'Guard open', text: 'The next ally to attack them has an edge.' });
      else if (e.id === 'edge_next_roll') statuses.push({ name: 'Inspired', text: 'Edge on their next ability roll.', good: true });
      else if (e.id === 'bane_next_roll' || e.id === 'bane_next_strike') statuses.push({ name: 'Off balance', text: 'Bane on their next roll.' });
      else if (e.id === 'reckless' || e.id === 'reckless_safe') statuses.push({ name: 'Reckless', text: e.id === 'reckless' ? 'Edge on strikes, but strikes against them have an edge too.' : 'Edge on strikes.', good: true });
      else if (e.id === 'speed_bonus') statuses.push({ name: 'Fast', text: `+${e.n} speed.`, good: true });
    }
    if (this.dying(u)) statuses.unshift({ name: 'Dying', text: `Can still act, but bleeds. Dies at ${-Math.floor(u.max / 2)} Stamina. Allies can help them spend a Recovery.` });
    if (u.hidden) statuses.push({ name: 'Hidden', text: "Can't be targeted. The next attack has an edge.", good: true });
    if (this.living('heroes').some((h) => h.marked === u.id)) statuses.push({ name: 'Marked', text: 'Heroes who can see it have an edge against it, and the tactician can spend focus when it is hurt.' });
    if (this.living('heroes').some((h) => h.judged === u.id)) statuses.push({ name: 'Judged', text: 'Takes holy damage each time it uses a main action.' });
    const c = u.chars;
    const sign = (n: number): string => (n > 0 ? `+${n}` : String(n));
    return {
      id: u.id,
      name: u.name,
      side: u.side,
      title: u.title,
      sprite: u.sprite,
      x: u.pos.x,
      y: u.pos.y,
      size: u.n,
      hp: squad ? squad.pool : u.stamina,
      maxHp: squad ? squad.max : u.max,
      temp: u.temp,
      ...(this.dying(u) ? { state: 'dying' } : this.winded(u) ? { state: 'winded' } : {}),
      dead: u.dead,
      acted: u.acted,
      isTurn: this.current === u,
      statuses,
      counters: u.hero
        ? [
            { name: u.resourceName[0]?.toUpperCase() + u.resourceName.slice(1), value: String(u.resource), text: u.hero.features[0]?.text ?? '' },
            { name: 'Surges', value: String(u.surges), text: `Spend up to 3 on a hit for +${this.highest(u)} damage each, or 2 to make an effect stick.` },
            { name: 'Recoveries', value: String(u.recoveries), text: `Each one restores ${u.recoveryValue} Stamina.` },
          ]
        : [],
      facts: [
        { label: squad ? 'Squad Stamina' : 'Stamina', value: `${squad ? squad.pool : u.stamina} of ${squad ? squad.max : u.max}${u.temp ? ` + ${u.temp} temporary` : ''}` },
        { label: 'Speed', value: String(this.speed(u)) },
        { label: 'Stability', value: String(u.stability) },
        { label: 'Size', value: u.sizeText },
        { label: 'Might, Agility, Reason, Intuition, Presence', value: [c.M, c.A, c.R, c.I, c.P].map(sign).join('  ') },
        ...(u.side === 'foes' ? [{ label: 'Free strike', value: String(u.freeStrike) }] : []),
      ],
      traits: u.hero ? u.hero.features.map((f) => ({ name: f.name, text: f.text })) : [...(u.monster?.abilities.map((a) => ({ name: a.name, text: this.describe(u, a).join('. ') })) ?? []), ...(u.monster?.traits ?? [])],
      ...(squad ? { group: squad.id } : {}),
    };
  }
}
