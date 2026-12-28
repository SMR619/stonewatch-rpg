import type { Answer, BattleResult, BattleView, Decision, Flow, GameEvent, QuickPlan, Side } from './decisions';
import { Rng } from './rng';

/** What every rules mode hands the engine. This is the whole interface a new mode has to fill in. */
export interface RulesModule<Setup> {
  id: string;
  name: string;
  /** Text the license of this mode's rules asks us to show. */
  notice: string;
  create(setup: Setup, rng: Rng): BattleSim;
}

export interface BattleSim {
  run(): Flow<BattleResult>;
  view(): BattleView;
  /** Takes everything that happened since the last call. */
  drainEvents(): GameEvent[];
  /** Fixed tactics: the same position always gives the same answer. No dice, no AI service. */
  decide(d: Decision): Answer;
  /** What the tactics would do here, without committing to anything. Feeds the Hint button. */
  hint(d: Decision): Answer;
  /** The sensible attack when the player just clicks an enemy: which one, and where to stand. */
  quickPlan(enemy: string): QuickPlan | null;
}

export interface SavedBattle {
  mode: string;
  seed: number;
  answers: Answer[];
}

interface Entry {
  answer: Answer;
  draws: number;
  byPlayer: boolean;
  /** What was being asked. */
  kind: Decision['kind'];
}

/**
 * Runs a fight and remembers every answer. Seed + answers is the entire save file: replaying them
 * rebuilds the exact same fight, which also gives us undo.
 */
export class BattleRunner<Setup> {
  private sim!: BattleSim;
  private rng!: Rng;
  private flow!: Flow<BattleResult>;
  private entries: Entry[] = [];
  decision: Decision | null = null;
  result: BattleResult | null = null;

  constructor(
    private readonly mode: RulesModule<Setup>,
    private readonly setup: Setup,
    readonly seed: number,
    /** Sides the tactics play. A robot test passes both. */
    readonly auto: ReadonlySet<Side> = new Set<Side>(['foes']),
    saved: readonly Answer[] = [],
  ) {
    this.start();
    for (const a of saved) this.apply(a, false);
  }

  private start(): void {
    this.rng = new Rng(this.seed);
    this.sim = this.mode.create(this.setup, this.rng);
    this.flow = this.sim.run();
    this.result = null;
    this.take(this.flow.next());
  }

  private take(r: IteratorResult<Decision, BattleResult>): void {
    if (r.done) {
      this.decision = null;
      this.result = r.value;
    } else this.decision = r.value;
  }

  private apply(a: Answer, byPlayer: boolean): void {
    if (!this.decision) return;
    this.entries.push({ answer: a, draws: this.rng.draws, byPlayer, kind: this.decision.kind });
    this.take(this.flow.next(a));
  }

  /** How many answers the fight has seen so far. */
  get length(): number {
    return this.entries.length;
  }

  /** The player's answer to the current decision. */
  answer(a: Answer): void {
    this.apply(a, true);
  }

  /** True when the current decision belongs to the tactics. */
  get waitingOnAuto(): boolean {
    return this.decision !== null && this.auto.has(this.decision.side);
  }

  /** Answers one decision for the side the tactics play (or any side, for the "decide for me" button). */
  autoStep(): void {
    if (this.decision) this.apply(this.sim.decide(this.decision), false);
  }

  /** Plays on until a person has to decide or the fight ends. */
  runAuto(limit = 100000): void {
    for (let i = 0; i < limit && this.waitingOnAuto; i++) this.autoStep();
  }

  /** How many answers to drop to get back to the player's last open choice, or 0 if a die has been rolled since. */
  private get steps(): number {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i] as Entry;
      if (!e.byPlayer || e.draws !== this.rng.draws) return 0;
      if (e.kind === 'turn' || e.kind === 'pickActor') return this.entries.length - i;
    }
    return 0;
  }

  get canUndo(): boolean {
    return this.steps > 0;
  }

  /** Goes back to the last time the player was free to choose what to do. Rebuilds the fight from its answers. */
  undo(): void {
    const n = this.steps;
    if (!n) return;
    const keep = this.entries.slice(0, -n);
    this.entries = [];
    this.start();
    for (const e of keep) this.apply(e.answer, e.byPlayer);
    this.sim.drainEvents();
  }

  view(): BattleView {
    return this.sim.view();
  }

  hint(): Answer | null {
    return this.decision ? this.sim.hint(this.decision) : null;
  }

  quickPlan(enemy: string): QuickPlan | null {
    return this.decision?.kind === 'turn' ? this.sim.quickPlan(enemy) : null;
  }

  events(): GameEvent[] {
    return this.sim.drainEvents();
  }

  save(): SavedBattle {
    return { mode: this.mode.id, seed: this.seed, answers: this.entries.map((e) => e.answer) };
  }

  /** For tests. */
  get simulation(): BattleSim {
    return this.sim;
  }
  get dice(): Rng {
    return this.rng;
  }
}
