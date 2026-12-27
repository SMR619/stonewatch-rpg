/**
 * What the wording after an ability's power roll does. The roll itself, damage, pushes and conditions
 * come from the data; only the "Effect" lines that say something special are written out here.
 */
import type { BoostOption, ExtraOption, Flow } from '../../core/decisions';
import { DIRS, gap, key, type Pt } from '../../core/grid';
import type { Cast, DrawSteelBattle } from './sim';
import type { Unit } from './unit';

export interface Script {
  /** Replaces the whole ability. Returns false if the player backed out. */
  custom?: (b: DrawSteelBattle, u: Unit, c: Cast) => Flow<boolean>;
  /** Choices between picking a target and rolling. Returns false to back out. */
  before?: (b: DrawSteelBattle, u: Unit, c: Cast) => Flow<boolean>;
  preRoll?: (b: DrawSteelBattle, u: Unit, c: Cast) => Flow;
  after?: (b: DrawSteelBattle, u: Unit, c: Cast) => Flow;
  /** Extra rolled damage. */
  damage?: (b: DrawSteelBattle, u: Unit, t: Unit, c: Cast) => number;
  boosts?: (b: DrawSteelBattle, u: Unit, c: Cast) => BoostOption[];
  /** Handles tier wording the parser leaves as text. */
  tierEffect?: (b: DrawSteelBattle, u: Unit, t: Unit, tier: 1 | 2 | 3, c: Cast) => Flow;
  tierNote?: [string, string, string];
  /** Why it can't be used right now. */
  why?: (b: DrawSteelBattle, u: Unit) => string | undefined;
  /** Mark and Judgment: put the effect on a creature. */
  apply?: (b: DrawSteelBattle, u: Unit, t: Unit) => Flow;
  /** A spell that is being kept up, at the start of the caster's turn. */
  persist?: (b: DrawSteelBattle, u: Unit, p: Unit['persist'][number]) => Flow;
  /** How keen "click an enemy" is to pick this. Higher wins. */
  quick?: number;
  /** An extra line for the odds card. `moving` = the player would walk first. */
  note?: (b: DrawSteelBattle, u: Unit, moving: boolean) => string | undefined;
}

/** Offers to keep a persistent spell going. */
function* keepUp(b: DrawSteelBattle, u: Unit, c: Cast, value: number, target?: Unit): Flow {
  if (u.dead || u.persist.some((p) => p.ability === c.ab.id && p.target === target?.id)) return;
  const held = u.persist.reduce((s, p) => s + p.value, 0);
  if (held + value > 2) return;
  if (yield* b.offer(u, 'persist', `Keep ${c.ab.name} going?`, `At the start of your turn you gain ${value} less essence and ${target ? 'it strikes again for free' : 'you can use a maneuver to cast it again for free'}.`, 'Keep it up', `-${value} essence a turn`)) u.persist.push({ ability: c.ab.id, value, ...(target ? { target: target.id } : {}) });
}

const allyOption = (a: Unit): { id: string; notes: string[] } => ({ id: a.id, notes: [`${a.stamina} of ${a.max} Stamina, ${a.recoveries} Recoveries`] });

/** Squares from which u could attack t after moving straight at them. */
function rushSpots(b: DrawSteelBattle, u: Unit, t: Unit, max: number): Array<{ p: Pt; path: Pt[] }> {
  const out: Array<{ p: Pt; path: Pt[] }> = [];
  const walk = (p: Pt, path: Pt[]): void => {
    if (gap(p, u.n, t.pos, t.n) === 1 && (path.length === 0 || b.canStand(u, p))) out.push({ p, path });
    if (path.length >= max) return;
    for (const d of DIRS) {
      const q = { x: p.x + d.x, y: p.y + d.y };
      if (gap(q, u.n, t.pos, t.n) >= gap(p, u.n, t.pos, t.n)) continue;
      if (!b.grid.fits(q, u.n) || b.grid.cutsCorner(p, q, u.n) || !b.canStand(u, q)) continue;
      walk(q, [...path, q]);
    }
  };
  walk(u.pos, []);
  return out.sort((a, c) => c.path.length - a.path.length);
}

export const SCRIPTS: Record<string, Script> = {
  // ------------------------------------------------------------ everyone
  grab: {
    *tierEffect(b, u, t) {
      // Tier 2: you can grab the target, but it gets a melee free strike first.
      if (!(yield* b.offer(u, 'grab_risk', `Grab ${t.name}?`, `${t.name} gets a free strike at you first.`, 'Grab'))) return;
      yield* b.freeStrike(t, { only: [u.id] });
      if (!u.dead && !t.dead) b.put(t, { id: 'grabbed', src: u.id, ends: 'stays' });
    },
    tierNote: ['nothing', 'grab, but it strikes you first', 'grab'],
  },
  escape_grab: {
    *custom(b, u, c) {
      const g = b.has(u, 'grabbed');
      if (!g?.src) return false;
      const holder = b.unit(g.src);
      const dice = b.rng.dice(2, 10);
      const natural = (dice[0] ?? 0) + (dice[1] ?? 0);
      const total = natural + Math.max(u.chars.M, u.chars.A);
      const small = u.sizeRank < holder.sizeRank ? -1 : 0;
      const weak = b.has(u, 'weakened') ? -1 : 0;
      c.natural = natural;
      const tier = (b.constructor as typeof DrawSteelBattle).tierOf(natural, total, Math.max(-2, small + weak) as -2 | -1 | 0);
      b.log(`${u.name} struggles: ${total}, tier ${tier}.`, 'roll');
      if (tier === 3) b.drop(u, g);
      else if (tier === 2 && (yield* b.offer(u, 'escape_risk', 'Break free?', `${holder.name} gets a free strike at you first.`, 'Break free'))) {
        yield* b.freeStrike(holder, { only: [u.id] });
        if (!u.dead) b.drop(u, g);
      }
      return true;
    },
  },

  // ------------------------------------------------------------ tactician
  mark: {
    why: (b, u) => (u.marked && b.enemies(u).length === 1 ? 'Your only enemy is already marked' : undefined),
    *custom(b, u, c) {
      const list = b.legalTargets(u, c.ab).filter((t) => t.id !== u.marked);
      const got = yield* b.pickUnits(u, 'mark', 'Mark whom?', list.map((t) => ({ id: t.id })), 1, 1, true);
      const t = got?.[0];
      if (!t) return false;
      yield* SCRIPTS['mark']!.apply!(b, u, t);
      return true;
    },
    // eslint-disable-next-line require-yield
    *apply(b, u, t) {
      u.marked = t.id;
      b.log(`${u.name} marks ${t.name}. Allies have an edge against it.`, 'good');
      b.emit({ t: 'status', id: t.id, text: 'marked', good: false });
    },
  },
  strike_now: {
    *custom(b, u, c) {
      const sig = (a: Unit): boolean => a.abilities.some((x) => x.signature && b.legalTargets(a, x).length > 0) || b.freeStrikeTargets(a).length > 0;
      const list = b.legalTargets(u, c.ab).filter((a) => b.canTrigger(a) && sig(a));
      const two = u.resource >= 5 && list.length >= 2;
      const got = yield* b.pickUnits(u, 'strike_now', two ? 'Who strikes now? A second ally costs 5 focus' : 'Who strikes now?', list.map(allyOption), 1, two ? 2 : 1, true);
      if (!got?.length) return false;
      if (got.length === 2) u.resource -= 5;
      b.log(`${u.name}: "Strike now!"`, 'big');
      for (const a of got) yield* grantStrike(b, a, {});
      return true;
    },
    why: (b, u) => (b.allies(u).some((a) => b.gap(u, a) <= 10 && b.canTrigger(a) && (b.freeStrikeTargets(a).length > 0 || a.abilities.some((x) => x.signature && b.legalTargets(a, x).length > 0))) ? undefined : 'No ally can hit anything right now'),
  },
  inspiring_strike: {
    tierNote: ['you or an ally spends a Recovery', 'you or an ally spends a Recovery', 'you and an ally each spend a Recovery and gain an edge'],
    *tierEffect(b, u, _t, tier, c) {
      if (c.notes['done']) return;
      c.notes['done'] = true;
      const near = b.allies(u).filter((a) => b.gap(u, a) <= 10);
      if (tier < 3) {
        const list = [u, ...near].filter((a) => a.recoveries > 0 && a.stamina < a.max);
        const got = yield* b.pickUnits(u, 'recover_one', 'Who spends a Recovery?', list.map(allyOption), 0, 1, true);
        if (got?.[0]) yield* b.recover(got[0]);
        return;
      }
      const got = yield* b.pickUnits(u, 'recover_ally', 'Which ally spends a Recovery and gains an edge?', near.map(allyOption), 0, 1, true);
      for (const a of [u, ...(got ?? [])]) {
        if (a.recoveries > 0 && a.stamina < a.max && (a !== u || (yield* b.offer(u, 'recover_self', `${u.name}: spend a Recovery too?`, `${u.stamina} of ${u.max} Stamina, ${u.recoveries} Recoveries.`, 'Yes')))) yield* b.recover(a);
        b.put(a, { id: 'edge_next_roll', src: u.id, ends: 'stays' });
      }
    },
  },
  hammer_and_anvil: {
    tierNote: ['one ally strikes', 'one ally strikes with an edge', 'two allies strike with an edge'],
    *tierEffect(b, u, t, tier) {
      const near = b.allies(u).filter((a) => b.gap(u, a) <= 10 && b.canTrigger(a));
      const can = near.filter((a) => a.abilities.some((x) => x.signature && x.keywords.includes('Strike') && b.legalTargets(a, x).some((y) => t.dead || y === t)) || b.freeStrikeTargets(a).some((y) => t.dead || y === t));
      const got = yield* b.pickUnits(u, 'anvil', tier === 3 ? 'Which two allies strike?' : 'Which ally strikes?', can.map(allyOption), 0, tier === 3 ? 2 : 1, true);
      for (const a of got ?? []) yield* grantStrike(b, a, { ...(tier > 1 ? { edge: 'hammer and anvil' } : {}), ...(t.dead ? {} : { only: [t.id] }), strikeOnly: true });
    },
  },
  protective_attack: {
    quick: 6,
    // eslint-disable-next-line require-yield
    *after(b, u, c) {
      for (const t of c.targets) b.put(t, { id: 'taunted', src: u.id, ends: 'eot' });
    },
  },
  patient_shot: { quick: 5, note: (_b, u, moving) => (moving || u.turn.has('moved') ? undefined : `Not moved: +${Math.max(u.chars.M, u.chars.A)} damage`), damage: (_b, u) => (u.turn.has('moved') ? 0 : Math.max(u.chars.M, u.chars.A)) },

  // ------------------------------------------------------------ fury
  to_the_death: {
    quick: 5,
    *after(b, u, c) {
      b.addSurges(u, 2);
      const t = c.targets[0];
      if (t && !t.dead && b.canTrigger(t) && b.gap(t, u) <= 1 && b.swing(t, u, null, 'melee', undefined, true).net >= 0) yield* b.freeStrike(t, { only: [u.id] });
    },
  },
  blood_for_blood: {
    boosts: (_b, u, c) => (c.targets.some((t) => !t.dead) && u.stamina > 6 ? [{ id: 'blood', label: 'Blood for blood', detail: 'Take 1d6 yourself to deal 1d6 more', max: 1 }] : []),
    *preRoll() {},
    damage: (b, _u, _t, c) => {
      if (!c.boosts['blood']) return 0;
      const d = b.rng.die(6);
      c.notes['blood'] = true;
      return d;
    },
    *after(b, u, c) {
      if (c.notes['blood']) yield* b.hurt(u, b.rng.die(6), { pure: true });
    },
  },
  devastating_rush: {
    quick: 6,
    *custom(b, u, c) {
      // Up to 3 squares straight at the target first; each square is 1 more damage.
      const reach = b.enemies(u).filter((t) => !t.hidden && b.gap(u, t) <= 4 && rushSpots(b, u, t, Math.min(3, b.speed(u))).length > 0 && b.sight(u, t) > 0);
      const got = yield* b.pickUnits(u, c.ab.id, 'Devastating Rush: choose a target within 4', reach.map((t) => {
        const far = rushSpots(b, u, t, Math.min(3, b.speed(u)))[0]?.path.length ?? 0;
        const o = b.targetOption(u, c.ab, t);
        return { ...o, notes: [...(o.notes ?? []), ...(far ? [`+${far} damage for the run-up`] : [])] };
      }), 1, 1, true);
      const t = got?.[0];
      if (!t) return false;
      const spot = rushSpots(b, u, t, Math.min(3, b.speed(u)))[0];
      if (!spot) return false;
      let moved = 0;
      if (spot.path.length) {
        moved = yield* b.walk(u, spot.path, false);
        u.turn.add('moved');
      }
      if (u.dead || t.dead || b.gap(u, t) > 1) return true;
      c.targets = [t];
      c.mode.set(t.id, 'melee');
      c.opts.bonus = moved;
      yield* b.resolve(c);
      c.notes['resolved'] = true;
      return true;
    },
    why: (b, u) => (b.enemies(u).some((t) => !t.hidden && b.gap(u, t) <= 4 && b.sight(u, t) > 0 && rushSpots(b, u, t, Math.min(3, b.speed(u))).length > 0) ? undefined : 'No enemy within a short run'),
  },

  // ------------------------------------------------------------ conduit
  blessed_light: {
    quick: 6,
    *after(b, u, c) {
      const tier = Math.max(...c.targets.map((t) => c.tier.get(t.id) ?? 1));
      const list = b.allies(u).filter((a) => b.gap(u, a) <= 12);
      const got = yield* b.pickUnits(u, 'give_surges', `Who gains ${tier} surge${tier === 1 ? '' : 's'}?`, list.map((a) => ({ id: a.id, notes: [`${a.surges} surges now`] })), 1, 1, false);
      if (got?.[0]) b.addSurges(got[0], tier);
    },
  },
  staggering_curse: { quick: 5 },
  ray_of_wrath: { quick: 2 },
  violence_will_not_aid_thee: {
    // eslint-disable-next-line require-yield
    *after(b, u, c) {
      for (const t of c.targets) b.put(t, { id: 'violence', src: u.id, ends: 'save' });
    },
  },
  healing_grace: {
    *custom(b, u, c) {
      const reach = 12;
      const near = [u, ...b.allies(u).filter((a) => b.gap(u, a) <= reach && b.sight(u, a) > 0)].filter((a) => (a.recoveries > 0 && a.stamina < a.max) || b.endable(a).length || b.has(a, 'prone'));
      const got = yield* b.pickUnits(u, c.ab.id, `Healing Grace: who spends a Recovery?${u.resource ? ` Each extra ally costs 1 piety (you have ${u.resource})` : ''}`, near.map(allyOption), 1, 1 + u.resource, true);
      if (!got?.length) return false;
      u.resource -= got.length - 1;
      b.log(`${u.name} calls on healing grace.`, 'good');
      for (const a of got) if (a.recoveries > 0 && a.stamina < a.max) yield* b.recover(a);
      for (const a of got) {
        while (u.resource >= 1 && a.recoveries > 0 && a.stamina <= a.max - Math.ceil(a.recoveryValue / 2) && (yield* b.offer(u, 'grace_more', `${a.name}: another Recovery?`, `${a.stamina} of ${a.max} Stamina, ${a.recoveries} Recoveries left.`, 'Yes', '1 piety'))) {
          u.resource--;
          yield* b.recover(a);
        }
        if (u.resource >= 1 && (b.endable(a).length || (b.has(a, 'prone') && !b.has(a, 'cant_stand'))) && (yield* b.offer(u, 'grace_free', `End an effect on ${a.name}?`, a.effects.map((e) => b.effectName(e)).join(', '), 'Yes', '1 piety'))) {
          u.resource--;
          yield* b.endOne(a);
        }
      }
      return true;
    },
    why: (b, u) => ([u, ...b.allies(u)].some((a) => (a.recoveries > 0 && a.stamina < a.max) || b.endable(a).length || b.has(a, 'prone')) ? undefined : 'Nobody needs healing'),
  },

  // ------------------------------------------------------------ shadow
  teamwork_has_its_place: {
    quick: 5,
    // eslint-disable-next-line require-yield
    *preRoll(b, u, c) {
      if (c.targets.some((t) => b.allies(u).some((a) => b.gap(a, t) <= 1))) b.addSurges(u, 1);
    },
  },
  fade: {
    quick: 6,
    tierNote: ['shift 1', 'shift 2', 'shift 3'],
    *tierEffect(b, u, _t, tier) {
      yield* b.shift(u, tier, `Fade: shift up to ${tier}`);
    },
  },
  get_in_get_out: {
    *custom(b, u, c) {
      // Shift up to your speed, split before and after the strike.
      const sp = b.speed(u);
      const spots = [u.pos, ...b.shiftCells(u, sp)];
      const from = new Map<string, { p: Pt; cost: number }>();
      for (const p of spots) {
        const cost = p === u.pos ? 0 : b.shiftPath(u, sp, p).length;
        for (const t of b.legalTargets(u, c.ab, p)) {
          const old = from.get(t.id);
          const edge = b.swing(u, t, c.ab, 'melee', p).net;
          const oldEdge = old ? b.swing(u, t, c.ab, 'melee', old.p).net : -9;
          if (!old || edge > oldEdge || (edge === oldEdge && cost < old.cost)) from.set(t.id, { p, cost });
        }
      }
      const list = b.enemies(u).filter((t) => from.has(t.id));
      const got = yield* b.pickUnits(u, c.ab.id, `Get In Get Out: choose a target you can reach (${sp} squares to split)`, list.map((t) => b.targetOption(u, c.ab, t)), 1, 1, true);
      const t = got?.[0];
      const spot = t && from.get(t.id);
      if (!t || !spot) return false;
      if (spot.cost) yield* b.walk(u, b.shiftPath(u, sp, spot.p), true);
      c.cost = b.costOf(u, c.ab, [t]);
      u.resource -= c.cost;
      c.targets = [t];
      c.mode.set(t.id, 'melee');
      yield* b.resolve(c);
      c.notes['resolved'] = true;
      if (!u.dead && sp > spot.cost) yield* b.shift(u, sp - spot.cost, `Get out: shift up to ${sp - spot.cost}`);
      return true;
    },
    why: (b, u) => {
      const ab = u.abilities.find((a) => a.id === 'get_in_get_out');
      if (!ab) return undefined;
      return [u.pos, ...b.shiftCells(u, b.speed(u))].some((p) => b.legalTargets(u, ab, p).length) ? undefined : 'No enemy within a shift';
    },
  },
  black_ash_teleport: {
    *custom(b, u) {
      let extra = 0;
      for (;;) {
        const n = 5 + extra;
        const cells = [];
        for (let y = u.pos.y - n; y <= u.pos.y + n; y++)
          for (let x = u.pos.x - n; x <= u.pos.x + n; x++) {
            const p = { x, y };
            if ((x === u.pos.x && y === u.pos.y) || !b.canStand(u, p) || b.grid.sight(u.pos, u.n, p, u.n) === 0) continue;
            const cover = b.enemies(u).every((e) => b.grid.sight(e.pos, e.n, p, u.n) < 2);
            cells.push({ x, y, ...(cover ? { note: 'Cover: you can hide here and gain a surge' } : {}) });
          }
        const extras: ExtraOption[] = u.resource > extra ? [{ id: 'far', label: '+1 square', detail: '1 insight' }] : [];
        const c = yield* b.pickCell(u, 'black_ash_teleport', `Black Ash Teleport: up to ${n} squares`, cells, { cancel: true, extras });
        if (typeof c === 'object' && 'extra' in c) {
          extra++;
          continue;
        }
        if (typeof c !== 'object' || !('x' in c)) return false;
        u.resource -= extra;
        u.pos = { x: c.x, y: c.y };
        b.emit({ t: 'step', id: u.id, path: [{ ...u.pos }], how: 'teleport' });
        b.log(`${u.name} steps through black ash.`, 'plain');
        u.effects = u.effects.filter((e) => e.id !== 'grabbed' && e.id !== 'restrained' && !(e.id === 'prone' && !b.has(u, 'cant_stand')));
        if (!b.canHide(u, true)) {
          b.hide(u);
          b.addSurges(u, 1);
        } else if (u.hidden && b.enemies(u).some((e) => b.sight(e, u) === 2)) b.reveal(u);
        return true;
      }
    },
  },

  // ------------------------------------------------------------ elementalist
  bifurcated_incineration: { quick: 5 },
  viscous_fire: { quick: 6 },
  hurl_element: {
    quick: 2,
    // eslint-disable-next-line require-yield
    *before(_b, _u, c) {
      c.damageType = 'fire'; // always the best choice for a fire elementalist; other types return when a foe resists fire
      return true;
    },
  },
  the_flesh_a_crucible: {
    *after(b, u, c) {
      const t = c.targets[0];
      if (t && !t.dead && !c.notes['again']) yield* keepUp(b, u, c, 1, t);
    },
    *persist(b, u, p) {
      const t = p.target ? b.units.find((x) => x.id === p.target) : undefined;
      if (!t || t.dead) {
        u.persist = u.persist.filter((x) => x !== p);
        return;
      }
      const ab = u.abilities.find((a) => a.id === 'the_flesh_a_crucible');
      if (!ab || b.gap(u, t) > 10 || b.sight(u, t) === 0) return;
      const c: Cast = {
        u, ab: { ...ab, action: 'none' }, opts: { free: true }, targets: [t], mode: new Map([[t.id, 'ranged']]), natural: 0, total: 0, tier: new Map(), dealt: new Map(), pot: new Map(), boosts: {}, extra: new Map(), cost: 0, notes: { again: true },
      };
      yield* b.resolve(c);
    },
  },
  conflagration: {
    *after(b, u, c) {
      yield* keepUp(b, u, c, 2);
    },
    *persist(b, u) {
      const ab = u.abilities.find((a) => a.id === 'conflagration');
      if (!ab || !b.areas(u, ab).some((a) => a.hits.length)) return;
      if (!(yield* b.offer(u, 'recast', 'Cast Conflagration again?', 'Uses your maneuver, costs no essence.', 'Cast it', 'Maneuver'))) return;
      if (yield* b.use(u, { ...ab, action: 'maneuver' }, { free: true })) b.budget.maneuver--;
    },
  },
  practical_magic: {
    *custom(b, u) {
      const foes = b.enemies(u).filter((t) => !t.hidden && b.gap(u, t) <= 10 && b.sight(u, t) > 0);
      const how = yield* b.choose(u, 'practical', 'Practical Magic', '', [
        { id: 'cancel', label: 'Back' },
        ...(foes.length ? [{ id: 'zap', label: `Deal ${u.chars.R} fire damage`, detail: 'Any enemy within 10. No roll.' }, { id: 'shove', label: 'Shove from afar', detail: 'Knockback with Reason, range 10' }] : []),
        { id: 'blink', label: `Teleport ${u.chars.R}`, detail: u.resource ? `+1 square per essence (you have ${u.resource})` : '' },
      ]);
      if (how === 'zap' || how === 'shove') {
        const list = how === 'shove' ? foes.filter((t) => t.sizeRank <= u.sizeRank) : foes;
        const got = yield* b.pickUnits(u, `practical_${how}`, how === 'zap' ? 'Who do you scorch?' : 'Who do you shove?', list.map((t) => ({ id: t.id })), 1, 1, true);
        const t = got?.[0];
        if (!t) return false;
        b.emit({ t: 'strike', id: u.id, targets: [t.id], style: 'magic', color: '#DFA620' });
        if (how === 'zap') yield* b.hurt(t, u.chars.R, { src: u, type: 'fire' });
        else {
          const dice = b.rng.dice(2, 10);
          const natural = (dice[0] ?? 0) + (dice[1] ?? 0);
          const s = b.swing(u, t, null, 'ranged');
          const tier = (b.constructor as typeof DrawSteelBattle).tierOf(natural, natural + u.chars.R, s.net);
          b.emit({ t: 'roll', id: u.id, dice, bonus: u.chars.R, total: natural + u.chars.R, label: 'Shove' });
          b.log(`${u.name} shoves ${t.name}: ${natural + u.chars.R}, tier ${tier}.`, 'roll');
          yield* b.forceMove(u, t, 'push', tier, {});
        }
        return true;
      }
      if (how !== 'blink') return false;
      let n = u.chars.R;
      if (u.resource > 0) {
        const more = yield* b.choose(u, 'blink_far', 'How far?', '', [{ id: '0', label: `${n} squares` }, ...Array.from({ length: Math.min(6, u.resource) }, (_, i) => ({ id: String(i + 1), label: `${n + i + 1} squares`, detail: `${i + 1} essence` }))]);
        const spent = Number(more);
        if (!(yield* b.teleport(u, n + spent, `Teleport up to ${n + spent}`))) return false;
        u.resource -= spent;
        n += spent;
        return true;
      }
      return yield* b.teleport(u, n, `Teleport up to ${n}`);
    },
  },

  // ------------------------------------------------------------ censor
  judgment: {
    *custom(b, u, c) {
      const list = b.legalTargets(u, c.ab).filter((t) => t.id !== u.judged);
      const got = yield* b.pickUnits(u, 'judgment', 'Judge whom?', list.map((t) => ({ id: t.id })), 1, 1, true);
      const t = got?.[0];
      if (!t) return false;
      yield* SCRIPTS['judgment']!.apply!(b, u, t);
      return true;
    },
    *apply(b, u, t) {
      u.judged = t.id;
      b.log(`${u.name} judges ${t.name}.`, 'good');
      b.emit({ t: 'status', id: t.id, text: 'judged', good: false });
      if (!u.turn.has('judged')) {
        u.turn.add('judged');
        if (b.gap(u, t) > 1) yield* b.forceMove(u, t, 'pull', 2 * u.chars.P, {});
      }
    },
  },
  your_allies_cannot_save_you: {
    quick: 5,
    *after(b, u, c) {
      const t = c.targets[0];
      if (!t) return;
      for (const e of b.enemies(u).filter((x) => x !== t && b.gap(t, x) <= 1)) yield* b.forceMove(u, e, 'push', u.chars.P, { from: t });
    },
  },
  weakening_brand: {
    quick: 6,
    // eslint-disable-next-line require-yield
    *after(b, u, c) {
      for (const t of c.targets) {
        b.put(t, { id: 'damage_weakness', src: u.id, ends: 'eot', n: u.chars.P });
        if (!t.dead) b.log(`${t.name} is branded: ${u.chars.P} extra damage from every hit.`, 'good');
      }
    },
  },
  the_gods_punish_and_defend: {
    *after(b, u) {
      if (u.recoveries <= 0) return;
      const list = [u, ...b.allies(u).filter((a) => b.gap(u, a) <= 10)].filter((a) => a.stamina < a.max);
      const got = yield* b.pickUnits(u, 'punish_defend', `Spend one of your ${u.recoveries} Recoveries to heal someone for ${u.recoveryValue}?`, list.map(allyOption), 0, 1, true);
      if (!got?.[0]) return;
      u.recoveries--;
      yield* b.healBy(got[0], u.recoveryValue);
    },
  },

  // ------------------------------------------------------------ goblins
  bow: {},
  swamp_gas: {
    *custom(b, u, c) {
      const options = b.grid.cubesWithin(u.pos, u.n, 3, 10);
      const list = options.map((o) => ({ at: o.at, cells: o.cells, hits: b.enemies(u).filter((h) => o.cells.some((p) => p.x === h.pos.x && p.y === h.pos.y)).map((h) => h.id) })).filter((o) => o.hits.length);
      if (!list.length) return false;
      const a = yield { kind: 'area', side: u.side, actor: u.id, tag: c.ab.id, prompt: 'Swamp Gas', areas: list, cancel: true };
      const pick = 'area' in a ? list[a.area] : undefined;
      if (!pick) return false;
      b.log(`${u.name} fills the air with swamp gas.`, 'bad');
      b.emit({ t: 'area', id: u.id, cells: pick.cells, color: '#44983E' });
      b.zones.push({
        id: `gas_${u.id}`, name: 'Swamp gas', owner: u.id, cells: new Set(pick.cells.map((p) => key(p.x, p.y))), hurts: 'heroes', difficult: true, perSquare: { n: 2, type: 'poison' }, color: '#44983E', text: 'Slow going, and 2 poison damage for every square you move in it. Gone when the stinker acts again or falls.',
      });
      return true;
    },
    why: (b, u) => (b.enemies(u).some((h) => b.gap(u, h) <= 10) ? undefined : 'Too far'),
  },
  swordplay: {
    *after(b, u, c) {
      const t = c.targets[0];
      if (!t || t.dead) return;
      const pals = b.allies(u).filter((a) => b.gap(a, t) <= 1);
      const got = yield* b.pickUnits(u, 'swordplay_ally', 'Which ally strikes?', pals.map((a) => ({ id: a.id })), 0, 1, true);
      if (got?.[0]) yield* b.freeStrike(got[0], { only: [t.id] });
    },
  },
  get_reckless: {
    *custom(b, u) {
      const pals = b.allies(u).filter((a) => b.gap(u, a) <= 5);
      if (!pals.length) return false;
      let safe = false;
      if (b.malice >= 2 && (yield* b.offer(u, 'reckless_safe', 'Pay 2 Malice so the goblins stay guarded?', '', 'Yes'))) {
        b.malice -= 2;
        safe = true;
      }
      b.log(`${u.name}: "Get reckless!" ${pals.length} goblins fight harder${safe ? '' : ', but leave themselves open'}.`, 'bad');
      for (const a of pals) a.effects.push({ id: safe ? 'reckless_safe' : 'reckless', src: u.id, ends: 'srcStart' });
      return true;
    },
    why: (b, u) => (b.allies(u).some((a) => b.gap(u, a) <= 5) ? undefined : 'No allies near'),
  },
};

/** An ally uses a signature ability (or a free strike) right now, as a free triggered action. */
export function* grantStrike(b: DrawSteelBattle, a: Unit, o: { edge?: string; only?: string[]; strikeOnly?: boolean }): Flow {
  if (a.dead || !b.canTrigger(a)) return;
  const ok = (t: Unit): boolean => !o.only || o.only.includes(t.id);
  const sigs = a.abilities.filter((x) => x.signature && (!o.strikeOnly || x.keywords.includes('Strike')) && (SCRIPTS[x.id]?.custom ? !SCRIPTS[x.id]?.why?.(b, a) : b.legalTargets(a, x).some(ok)) && (!o.only || !SCRIPTS[x.id]?.custom || b.legalTargets(a, x).some(ok)));
  const free = b.freeStrikeTargets(a).filter(ok);
  const options = [...sigs.map((s) => ({ id: s.id, label: s.name, detail: `${s.distanceText}. ${s.roll ? b.tierText(a, s, 2, s.distance.melee ? 'melee' : 'ranged') : ''}` })), ...(free.length && !sigs.length ? [{ id: 'free', label: 'Free strike' }] : [])];
  if (!options.length) {
    b.log(`${a.name} has nobody to strike.`, 'plain');
    return;
  }
  const pick = options.length === 1 ? (options[0] as { id: string }).id : yield* b.choose(a, 'granted', `${a.name}: strike with what?`, '', options);
  if (pick === 'free') {
    yield* b.freeStrike(a, { prompt: `${a.name}: free strike`, ...(o.only ? { only: o.only } : {}), ...(o.edge ? { edge: o.edge } : {}) });
    return;
  }
  const ab = sigs.find((s) => s.id === pick);
  if (ab) yield* b.use(a, ab, { free: true, prompt: `${a.name}: ${ab.name}`, ...(o.only ? { only: o.only } : {}), ...(o.edge ? { extraEdge: o.edge } : {}) });
}
