import type { Answer, BattleResult, BattleView, Decision, Flow, GameEvent, Side } from './decisions';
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
    this.entries.push({ answer: a, draws: this.rng.draws, byPlayer });
    this.take(this.flow.next(a));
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

  /** The player's last answer can be taken back if no die has been rolled since and nobody else has acted. */
  get canUndo(): boolean {
    const last = this.entries.at(-1);
    return !!last && last.byPlayer && last.draws === this.rng.draws;
  }

  undo(): void {
    if (!this.canUndo) return;
    const keep = this.entries.slice(0, -1);
    this.entries = [];
    this.start();
    for (const e of keep) this.apply(e.answer, e.byPlayer);
    this.sim.drainEvents();
  }

  view(): BattleView {
    return this.sim.view();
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
