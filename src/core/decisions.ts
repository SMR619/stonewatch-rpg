/**
 * The contract between a rules mode and everything else.
 *
 * A fight is one long function that pauses whenever somebody has to decide something. Each pause
 * is a Decision made of plain data: the screen draws it, the monster tactics answer it, tests
 * answer it from a script. The screen never needs to know which rules are running.
 */
import type { Pt, Terrain } from './grid';

export type Side = 'heroes' | 'foes';

/** One button on the action bar. */
export interface ActionView {
  id: string;
  name: string;
  /** Where it sits: what kind of action it uses up. */
  slot: 'main' | 'maneuver' | 'move' | 'free';
  /** Short cost text, for example "3 ferocity". */
  cost?: string;
  /** One line: who it can hit and from where. */
  range?: string;
  /** Rules text, one entry per paragraph. */
  text: string[];
  enabled: boolean;
  /** Why it is greyed out. */
  why?: string;
  /** Enemies it could hit from here: lets a click on an enemy pick the attack. */
  canHit?: string[];
  /** The rules mode's suggestion when the player just clicks an enemy. Higher wins. */
  quick?: number;
  /** True when picking it leads to choosing targets or a place, so there is still a way back. */
  aim?: boolean;
  tags?: string[];
}

export interface MoveOption {
  x: number;
  y: number;
  cost: number;
  path: Pt[];
  /** What bad thing happens on the way, for example "Orc can strike you". */
  warn?: string;
}

export interface TargetOption {
  id: string;
  /** Edges, banes, cover: why this target is easier or harder. */
  notes?: string[];
  /** Expected results, worst to best, with the chance of each. */
  odds?: Array<{ label: string; chance: number; result: string }>;
}

export interface CellOption {
  x: number;
  y: number;
  /** What happens there, for example "slams into the wall: 4 damage". */
  note?: string;
  bad?: boolean;
}

export interface AreaOption {
  at: Pt;
  cells: Pt[];
  /** Creatures it would affect. */
  hits: string[];
}

export interface ChoiceOption {
  id: string;
  label: string;
  detail?: string;
}

/** Something that can be added to a pick before it is made, such as an ally's trigger that adds distance. */
export interface ExtraOption {
  id: string;
  label: string;
  detail?: string;
}

export interface BoostOption {
  id: string;
  label: string;
  detail?: string;
  max: number;
  /** Options that share a group can't be combined. */
  group?: string;
  /** Available, but unlikely to matter right now. The screen may skip a question made only of these. */
  minor?: boolean;
}

/** What a plain click on an enemy would do. */
export interface QuickPlan {
  action: string;
  name: string;
  /** Where to walk first, if the enemy is out of reach from here. */
  move?: MoveOption;
  target: TargetOption;
}

interface Base {
  /** Whose decision it is. */
  side: Side;
  /** The creature it is about. */
  actor: string;
  prompt: string;
  /** Machine-readable reason, used by the tactics and by tests. */
  tag: string;
}

export type Decision =
  | (Base & { kind: 'pickActor'; options: string[] })
  | (Base & { kind: 'turn'; actions: ActionView[]; moves: MoveOption[]; moveLeft: number; budget: Array<{ label: string; left: boolean }> })
  | (Base & { kind: 'targets'; options: TargetOption[]; min: number; max: number; cancel: boolean; extras?: ExtraOption[] })
  | (Base & { kind: 'cell'; cells: CellOption[]; cancel: boolean; skip: boolean; extras?: ExtraOption[]; from?: string })
  | (Base & { kind: 'area'; areas: AreaOption[]; cancel: boolean })
  | (Base & { kind: 'choose'; options: ChoiceOption[]; detail?: string; cancel?: boolean })
  | (Base & { kind: 'boost'; options: BoostOption[]; detail?: string });

export type Answer =
  | { id: string } // pickActor, choose, or an extra on a pick
  | { move: Pt }
  | { action: string }
  | { end: true }
  | { targets: string[] }
  | { cell: Pt }
  | { area: number }
  | { boost: Record<string, number> }
  | { skip: true }
  | { cancel: true };

export type Tone = 'plain' | 'good' | 'bad' | 'info' | 'roll' | 'big';

/** Things that happened, in order, for the log and the animations. */
export type GameEvent =
  | { t: 'log'; text: string; tone: Tone }
  | { t: 'round'; n: number }
  | { t: 'turn'; id: string }
  | { t: 'step'; id: string; path: Pt[]; how: 'walk' | 'shift' | 'forced' | 'teleport' }
  | { t: 'strike'; id: string; targets: string[]; style: 'melee' | 'ranged' | 'magic'; color?: string }
  | { t: 'area'; id: string; cells: Pt[]; color?: string }
  | { t: 'roll'; id: string; dice: number[]; bonus: number; total: number; label: string; crit?: boolean }
  | { t: 'damage'; id: string; n: number; type?: string; hp: number; temp: number }
  | { t: 'heal'; id: string; n: number; hp: number; temp: number }
  | { t: 'status'; id: string; text: string; good: boolean }
  | { t: 'down'; id: string }
  | { t: 'spawn'; id: string };

export interface StatusView {
  name: string;
  /** Plain explanation, shown when the player asks. */
  text: string;
  good?: boolean;
}

export interface UnitView {
  id: string;
  name: string;
  side: Side;
  title: string;
  sprite: string;
  x: number;
  y: number;
  size: number;
  hp: number;
  maxHp: number;
  temp: number;
  /** Hurt marker for this rules mode: "winded", "bloodied", "dying". */
  state?: string;
  dead: boolean;
  acted: boolean;
  isTurn: boolean;
  statuses: StatusView[];
  /** Named counters: resource, surges, recoveries. */
  counters: Array<{ name: string; value: string; text: string }>;
  /** Everything the inspect card shows, already worded. */
  facts: Array<{ label: string; value: string }>;
  traits: Array<{ name: string; text: string }>;
  /** Members of one group share a mark on the board. */
  group?: string;
}

export interface ZoneView {
  cells: Pt[];
  color: string;
  name: string;
  text: string;
}

export interface BattleView {
  round: number;
  terrain: Terrain[][];
  units: UnitView[];
  zones: ZoneView[];
  counters: Array<{ name: string; value: string; text: string }>;
}

export interface BattleResult {
  winner: Side | 'draw';
  rounds: number;
}

/** A pausing step of the fight. */
export type Flow<T = void> = Generator<Decision, T, Answer>;
