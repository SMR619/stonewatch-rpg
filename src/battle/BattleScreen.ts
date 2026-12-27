/**
 * The fight screen: board on one side, one panel that always holds the current question. It reads
 * plain Decisions and sends back plain Answers, so it does not know which rules are being played.
 */
import Phaser from 'phaser';
import type { ActionView, Answer, BattleView, Decision, GameEvent, QuickPlan, TargetOption, Tone, UnitView } from '../core/decisions';
import type { Pt } from '../core/grid';
import { BattleRunner } from '../core/runner';
import { paintSprite } from '../art/sprites';
import { BoardScene, noMarks, TILE, type Marks } from './BoardScene';
import { button, el } from './dom';
import type { FightMode } from './modes';
import { Pads, type Command, type Device } from './pads';
import { PACES, settings, store, type FightSave } from './store';

export interface FightOptions {
  mode: FightMode;
  party: string[];
  difficulty: string;
  seed: number;
  answers?: Answer[];
  onLeave: () => void;
  onAgain: () => void;
}

type Turn = Extract<Decision, { kind: 'turn' }>;
type Step = (d: Decision) => Answer | null;
const SLOT_NAMES = { main: 'Main', maneuver: 'Maneuver', move: 'Move', free: 'Free' } as const;
const same = (a: Pt | null | undefined, b: Pt | null | undefined): boolean => !!a && !!b && a.x === b.x && a.y === b.y;
const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function spriteCanvas(id: string, cls = 'sprite'): HTMLCanvasElement {
  const c = el('canvas', cls);
  c.width = TILE;
  c.height = TILE;
  const ctx = c.getContext('2d');
  if (ctx) paintSprite(ctx, id);
  return c;
}

export class BattleScreen {
  readonly root = el('div', 'fight');
  private readonly host = el('div', 'canvas');
  private readonly floats = el('div', 'floats');
  private readonly banner = el('div', 'banner');
  private readonly rollBox = el('div', 'roll');
  private readonly tip = el('div', 'tip');
  private readonly board = el('div', 'board', this.host, this.floats, this.rollBox, this.banner);
  private readonly top = el('div', 'top');
  private readonly party = el('div', 'party');
  private readonly logBox = el('div', 'log');
  private readonly command = el('div', 'command');
  private readonly cover = el('div', 'cover');

  private runner: BattleRunner<unknown>;
  private scene = new BoardScene();
  private game: Phaser.Game;
  private pads: Pads;
  private watcher: ResizeObserver;
  private view: BattleView;
  private busy = true;
  private gone = false;
  private device: Device = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
  private hover: Pt | null = null;
  /** What a first tap is showing; the second tap on it goes ahead. */
  private preview: Pt | null = null;
  private picked: string[] = [];
  private areaAt = -1;
  private boost: Record<string, number> = {};
  private queue: Step[] = [];
  private focusAction = -1;
  private showBasics = false;
  private hinted: Answer | null = null;
  private inspecting: string | null = null;
  private opts = settings();
  private zoomStep = 0;
  private logMarks = new Map<number, number>();
  private plans = new Map<string, QuickPlan | null>();

  constructor(private readonly o: FightOptions) {
    this.runner = new BattleRunner(o.mode.module, o.mode.setup(o.party, o.difficulty), o.seed, new Set(['foes'] as const), o.answers ?? []);
    if (o.answers?.length) this.runner.events();
    this.view = this.runner.view();
    this.root.append(this.top, this.board, this.command, this.party, this.logBox, this.tip, this.cover);
    this.root.dataset['device'] = this.device;
    this.logBox.setAttribute('role', 'log');
    this.scene.floater = (at, text, tone) => this.float(at, text, tone);
    this.scene.onReady = () => {
      this.scene.pace = PACES[this.opts.pace];
      this.scene.sync(this.view);
      this.layout();
      this.scene.centerOn(this.firstLook());
      void this.pump();
    };
    this.game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: this.host,
      width: 64,
      height: 64,
      backgroundColor: '#0b0b12',
      pixelArt: true,
      roundPixels: true,
      banner: false,
      audio: { noAudio: true },
      input: { mouse: false, touch: false, keyboard: false, gamepad: false },
      scale: { mode: Phaser.Scale.NONE },
      scene: [this.scene],
    });
    this.pads = new Pads((c, from) => this.onCommand(c, from));
    this.watcher = new ResizeObserver(() => this.layout());
    this.watcher.observe(this.board);
    this.pointers();
  }

  destroy(): void {
    this.gone = true;
    this.pads.stop();
    this.watcher.disconnect();
    this.game.destroy(true);
    this.root.remove();
  }

  /** Where the camera starts: the middle of the map if it all fits, otherwise the party. */
  private firstLook(): Pt {
    const mine = this.view.units.filter((u) => u.side === 'heroes');
    const seen = this.board.clientWidth * this.dpr() >= (this.scene.cols - 1) * TILE * this.scene.zoom;
    if (seen || !mine.length) return { x: (this.scene.cols - 1) / 2, y: (this.scene.rows - 1) / 2 };
    return { x: mine.reduce((n, u) => n + u.x, 0) / mine.length, y: mine.reduce((n, u) => n + u.y, 0) / mine.length };
  }

  // ------------------------------------------------------------------ the loop

  private async pump(): Promise<void> {
    this.busy = true;
    this.clearPicks();
    this.renderCommand();
    this.refreshBoard();
    for (;;) {
      await this.playEvents();
      if (this.gone) return;
      if (this.runner.result) {
        this.finish();
        return;
      }
      if (this.runner.waitingOnAuto) {
        this.runner.autoStep();
        continue;
      }
      const d = this.runner.decision;
      if (!d) return;
      const quick = this.nextQueued(d);
      if (!quick) break;
      this.remember();
      this.runner.answer(quick);
    }
    this.busy = false;
    this.save();
    this.present();
  }

  /** Steps the player already asked for with one click, and questions the settings say not to ask. */
  private nextQueued(d: Decision): Answer | null {
    if (d.kind === 'boost' && !this.opts.askAll && d.options.every((o) => o.minor)) return { boost: {} };
    const step = this.queue.shift();
    if (!step) return null;
    const a = step(d);
    if (!a) this.queue = [];
    return a;
  }

  private remember(): void {
    this.logMarks.set(this.runner.length, this.logBox.childElementCount);
  }

  private send(a: Answer, then: Step[] = []): void {
    if (this.busy || !this.runner.decision) return;
    this.queue = then;
    this.remember();
    this.runner.answer(a);
    void this.pump();
  }

  private undo(): void {
    if (this.busy || !this.runner.canUndo) return;
    this.queue = [];
    this.runner.undo();
    const keep = this.logMarks.get(this.runner.length);
    if (keep !== undefined) while (this.logBox.childElementCount > keep) this.logBox.lastElementChild?.remove();
    this.view = this.runner.view();
    this.scene.sync(this.view);
    this.save();
    this.present();
  }

  private async playEvents(): Promise<void> {
    for (const e of this.runner.events()) {
      if (this.gone) return;
      await this.playOne(e);
    }
    this.view = this.runner.view();
    this.scene.sync(this.view);
    this.renderTop();
    this.renderParty();
  }

  private wait(ms: number): Promise<void> {
    return new Promise((done) => setTimeout(done, ms / this.scene.pace));
  }

  private async playOne(e: GameEvent): Promise<void> {
    if (e.t === 'log') {
      this.addLog(e.text, e.tone);
      const foes = this.runner.waitingOnAuto || this.view.units.some((u) => u.isTurn && u.side === 'foes');
      if (foes && e.tone !== 'big') await this.wait(e.tone === 'roll' ? 420 : 130);
    } else if (e.t === 'round') {
      this.banner.textContent = `Round ${e.n}`;
      this.banner.classList.remove('go');
      void this.banner.offsetWidth;
      this.banner.classList.add('go');
      await this.wait(500);
    } else if (e.t === 'roll') {
      this.rollBox.replaceChildren(
        el('b', '', e.label),
        ...e.dice.map((n) => el('span', 'die', String(n))),
        el('span', '', e.bonus ? `${e.bonus < 0 ? '−' : '+'} ${Math.abs(e.bonus)}` : ''),
        el('b', 'total', `= ${e.total}`),
        ...(e.crit ? [el('b', 'crit', 'Critical!')] : []),
      );
      this.rollBox.classList.add('on');
      await this.wait(430);
      clearTimeout(this.rollTimer);
      this.rollTimer = window.setTimeout(() => this.rollBox.classList.remove('on'), 2600);
    } else await this.scene.play(e);
  }
  private rollTimer = 0;

  private addLog(text: string, tone: Tone): void {
    this.logBox.append(el('p', tone, text));
    while (this.logBox.childElementCount > 400) this.logBox.firstElementChild?.remove();
    this.logBox.scrollTop = this.logBox.scrollHeight;
    if (this.busy) {
      const line = this.command.querySelector('.ticker');
      if (line) line.textContent = text;
    }
  }

  private float(at: Pt, text: string, tone: string): void {
    const p = this.scene.place(at);
    const k = this.dpr();
    const n = el('span', `f ${tone}`, text);
    const busy = this.floats.querySelectorAll('.f').length % 3;
    n.style.left = `${(p.x + (TILE * this.scene.zoom) / 2) / k}px`;
    n.style.top = `${p.y / k - busy * 14}px`;
    this.floats.append(n);
    setTimeout(() => n.remove(), 1100);
  }

  private save(): void {
    const s: FightSave = { party: this.o.party, difficulty: this.o.difficulty, revision: this.o.mode.revision, round: this.view.round, battle: this.runner.save() };
    store(`fight:${this.o.mode.module.id}`, s);
  }

  private finish(): void {
    store(`fight:${this.o.mode.module.id}`, null);
    this.busy = true;
    this.renderCommand();
    const r = this.runner.result;
    const won = r?.winner === 'heroes';
    const heroes = this.view.units.filter((u) => u.side === 'heroes');
    const box = el(
      'div', 'sheet end',
      el('h2', '', won ? 'Victory' : r?.winner === 'draw' ? 'Nobody wins' : 'The party falls'),
      el('p', '', won ? `The yard is yours after ${r.rounds} round${r.rounds === 1 ? '' : 's'}. ${heroes.filter((h) => !h.dead).length} of ${heroes.length} heroes are standing.` : 'The goblins hold the yard. Try another party, or lean on the Hint button.'),
      el('div', 'row', button('go', () => this.o.onAgain(), 'Fight again'), button('', () => this.o.onLeave(), 'Change party')),
    );
    this.cover.replaceChildren(box);
    this.cover.classList.add('on');
    box.querySelector('button')?.focus();
  }

  // ------------------------------------------------------------------ showing the question

  private clearPicks(): void {
    this.preview = null;
    this.picked = [];
    this.areaAt = -1;
    this.boost = {};
    this.hinted = null;
    this.inspecting = null;
    this.focusAction = -1;
    this.plans.clear();
  }

  private present(): void {
    this.clearPicks();
    const d = this.runner.decision;
    if (!d) return;
    if (d.kind === 'area') this.areaAt = d.areas.length === 1 ? 0 : -1;
    if (d.kind === 'targets' && d.options.length === 1 && d.max === 1) this.picked = [];
    if (d.kind === 'targets' && this.wanted && d.max > 1 && d.options.some((x) => x.id === this.wanted)) this.picked = [this.wanted];
    this.wanted = null;
    const who = this.unit(d.actor);
    if (who && (d.kind === 'turn' || d.kind === 'choose' || d.kind === 'boost')) this.scene.show(who, 4);
    if ((this.device === 'keys' || this.device === 'pad') && who && d.kind === 'turn') this.hover = { x: who.x, y: who.y };
    if (this.device === 'touch') this.hover = null;
    this.renderTop();
    this.renderParty();
    this.renderCommand();
    this.refreshBoard();
  }
  /** Enemy the player clicked when the attack can take more targets. */
  private wanted: string | null = null;

  private unit(id: string): UnitView | undefined {
    return this.view.units.find((u) => u.id === id);
  }
  private unitAt(p: Pt): UnitView | undefined {
    return this.view.units.find((u) => !u.dead && p.x >= u.x && p.y >= u.y && p.x < u.x + u.size && p.y < u.y + u.size);
  }
  private plan(id: string): QuickPlan | null {
    let p = this.plans.get(id);
    if (p === undefined) this.plans.set(id, (p = this.runner.quickPlan(id)));
    return p;
  }

  private renderTop(): void {
    const foes = this.view.units.filter((u) => u.side === 'foes' && !u.dead).length;
    this.top.replaceChildren(
      el('b', '', this.o.mode.encounterName),
      el('span', '', `Round ${Math.max(1, this.view.round)}`),
      el('span', '', `${foes} ${foes === 1 ? 'enemy' : 'enemies'}`),
      ...this.view.counters.map((c) => {
        const n = el('span', 'count', `${c.name} `, el('b', '', c.value));
        n.title = c.text;
        return n;
      }),
      button('menu', () => this.menu(), 'Menu'),
    );
  }

  private renderParty(): void {
    const d = this.busy ? null : this.runner.decision;
    const pickable = new Set(d?.kind === 'pickActor' ? d.options : d?.kind === 'targets' ? d.options.map((x) => x.id) : []);
    this.party.replaceChildren(
      ...this.view.units
        .filter((u) => u.side === 'heroes')
        .map((u) => {
          const frac = Math.max(0, u.hp / u.maxHp);
          const fill = el('i', '');
          fill.style.width = pct(Math.min(1, frac));
          const card = button(
            `hero${u.dead ? ' dead' : ''}${u.isTurn ? ' now' : ''}${u.acted ? ' acted' : ''}${pickable.has(u.id) ? ' can' : ''}${u.state ? ` ${u.state}` : ''}${this.picked.includes(u.id) ? ' picked' : ''}`,
            () => {
              if (pickable.has(u.id)) this.pick({ x: u.x, y: u.y }, true);
              else this.inspect(u.id);
            },
            spriteCanvas(u.sprite),
            el('span', 'who', el('b', '', u.name), el('small', '', u.dead ? 'Fallen' : u.isTurn ? 'Acting' : u.acted ? 'Done' : '')),
            el('span', 'hp', fill, el('em', '', `${u.hp}/${u.maxHp}${u.temp ? ` +${u.temp}` : ''}`)),
            el('span', 'counts', ...u.counters.map((c, i) => el('span', '', el('small', '', i === 0 ? c.name : (c.name[0] ?? '')), ` ${c.value}`))),
            u.statuses.length ? el('span', 'stat', u.statuses.map((s) => s.name).join(', ')) : null,
          );
          card.setAttribute('aria-label', `${u.name}, ${u.hp} of ${u.maxHp}`);
          card.tabIndex = -1;
          return card;
        }),
    );
  }

  private renderCommand(): void {
    const d = this.busy ? null : this.runner.decision;
    if (!d) {
      this.command.className = 'command busy';
      const last = this.logBox.lastElementChild?.textContent ?? '';
      this.command.replaceChildren(el('p', 'ticker', last));
      return;
    }
    const kids: Node[] = [];
    const row = el('div', 'row tools');
    if (d.kind === 'turn') row.append(...this.tabs());
    if (this.runner.canUndo) row.append(button('', () => this.undo(), 'Undo'));
    row.append(button(this.hinted ? 'on' : '', () => this.hint(), 'Hint'));
    if (d.kind === 'turn') row.append(button('endturn', () => this.endTurn(), 'End turn'));
    const head = el('div', 'head', el('h2', '', this.busy ? '' : d.prompt));
    if (d.kind === 'turn') head.append(el('span', 'budget', ...d.budget.map((b) => el('span', b.left ? 'left' : 'spent', `${b.left ? '◆' : '◇'} ${b.label}`))));
    head.append(row);
    kids.push(head);
    if (this.hinted) kids.push(el('p', 'hint', `Try this: ${this.describe(this.hinted, d)}`, button('go', () => this.takeHint(), 'Do it')));

    if (d.kind === 'pickActor')
      kids.push(
        el('div', 'options big', ...d.options.map((id) => {
          const u = this.unit(id);
          return button('opt', () => this.send({ id }), u ? spriteCanvas(u.sprite) : null, el('span', '', el('b', '', u?.name ?? id), el('small', '', u?.title ?? '')));
        })),
      );
    else if (d.kind === 'turn') kids.push(this.actionBar(d));
    else if (d.kind === 'choose')
      kids.push(...(d.detail ? [el('p', 'detail', d.detail)] : []), el('div', 'options', ...d.options.map((x) => button('opt', () => this.send({ id: x.id }), el('span', '', el('b', '', x.label), x.detail ? el('small', '', x.detail) : null)))));
    else if (d.kind === 'boost') kids.push(...this.boostPanel(d));
    else kids.push(...this.aimPanel(d));
    if (this.device === 'keys') kids.push(el('p', 'keys', 'Arrows move the cursor. Enter acts. Q and R pick an action, F uses it. I looks closer. Z goes back. E ends the turn. H hints.'));
    if (this.device === 'pad') kids.push(el('p', 'keys', 'Ⓐ act  Ⓑ back  LB RB pick an action  Ⓧ use it  Ⓨ look closer  RT hint  Menu ends the turn'));
    this.command.className = `command ${d.kind}`;
    this.command.replaceChildren(...kids);
    if ((this.device === 'keys' || this.device === 'pad') && (d.kind === 'choose' || d.kind === 'boost' || d.kind === 'pickActor')) this.command.querySelector<HTMLElement>('.options button, .options + .row button')?.focus();
    else if (this.device !== 'mouse' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  private actionBar(d: Turn): HTMLElement {
    const own = d.actions.filter((a) => !a.tags?.includes('basic'));
    const basic = d.actions.filter((a) => a.tags?.includes('basic'));
    let n = 0;
    const make = (a: ActionView): HTMLElement => {
      const i = n++;
      const b = button(
        `act ${a.slot}${a.enabled ? '' : ' off'}${this.focusAction === i ? ' focus' : ''}`,
        () => this.useAction(a),
        el('b', '', a.name),
        !a.enabled && a.why ? el('small', 'why', a.why) : el('small', '', `${SLOT_NAMES[a.slot]}${a.tags?.includes('uses main') ? ' (uses your main)' : ''}${a.cost ? `, ${a.cost}` : ''}`),
        this.device === 'keys' && i < 10 ? el('kbd', '', String((i + 1) % 10)) : null,
      );
      b.setAttribute('aria-disabled', String(!a.enabled));
      b.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') this.showAction(a);
      });
      b.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') this.hideTip();
      });
      let hold = 0;
      b.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'mouse') hold = window.setTimeout(() => this.showAction(a), 420);
      });
      for (const t of ['pointerup', 'pointercancel', 'pointerleave'] as const) b.addEventListener(t, () => clearTimeout(hold));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.showAction(a);
      });
      return b;
    };
    this.actionOrder = [...own, ...basic];
    const bar = el('div', `bar${this.showBasics ? ' basics' : ''}`);
    bar.append(el('div', 'acts own', ...own.map(make)), el('div', 'acts basic', ...basic.map(make)));
    return bar;
  }
  private actionOrder: ActionView[] = [];

  private tabs(): HTMLElement[] {
    const flip = (basics: boolean) => (): void => {
      this.showBasics = basics;
      this.renderCommand();
    };
    return [button(`tab${this.showBasics ? '' : ' on'}`, flip(false), 'Abilities'), button(`tab${this.showBasics ? ' on' : ''}`, flip(true), 'Basics')];
  }

  private endTurn(): void {
    if (this.runner.decision?.kind === 'turn') this.send({ end: true });
  }

  private useAction(a: ActionView): void {
    if (this.busy) return;
    if (!a.enabled) {
      this.showAction(a);
      return;
    }
    // With a finger there is no hover, so an action that can't be backed out of explains itself first.
    if (this.device === 'touch' && !a.aim && this.tipFor !== a.id) {
      this.showAction(a, true);
      return;
    }
    this.send({ action: a.id });
  }

  private boostPanel(d: Extract<Decision, { kind: 'boost' }>): Node[] {
    const list = el('div', 'options');
    const go = button('go', () => this.send({ boost: this.boost }), '');
    const label = (): void => {
      go.textContent = Object.values(this.boost).some(Boolean) ? 'Use these' : 'Keep it as rolled';
    };
    const set = (o: (typeof d.options)[number], v: number): void => {
      for (const x of d.options) if (x !== o && x.group && x.group === o.group && v > 0) delete this.boost[x.id];
      if (v > 0) this.boost[o.id] = v;
      else delete this.boost[o.id];
      draw();
      label();
    };
    const draw = (): void => {
      list.replaceChildren(
        ...d.options.map((o) => {
          const v = this.boost[o.id] ?? 0;
          return button(`opt toggle${v ? ' on' : ''}`, () => set(o, v >= o.max ? 0 : v + 1), el('span', '', el('b', '', o.max > 1 ? `${o.label}: ${v} of ${o.max}` : `${v ? '☑' : '☐'} ${o.label}`), o.detail ? el('small', '', o.detail) : null));
        }),
      );
    };
    draw();
    label();
    return [...(d.detail ? [el('p', 'detail', d.detail)] : []), list, el('div', 'row', go)];
  }

  private aimPanel(d: Extract<Decision, { kind: 'targets' | 'cell' | 'area' }>): Node[] {
    const row = el('div', 'row');
    const how =
      d.kind === 'targets'
        ? d.max > 1
          ? `Pick up to ${d.max}, then confirm. ${this.picked.length} picked.`
          : this.device === 'touch'
            ? 'Tap a marked creature to see the odds, tap again to go.'
            : 'Click a marked creature.'
        : d.kind === 'cell'
          ? 'Pick a marked square.'
          : d.areas.length === 1
            ? `Hits ${d.areas[0]?.hits.map((h) => this.unit(h)?.name).join(', ')}.`
            : this.device === 'touch'
              ? 'Tap to place it, tap inside it to go.'
              : 'Point at where it should land.';
    if (d.kind === 'targets') {
      const ready = this.picked.length >= Math.max(1, d.min) || d.min === 0;
      if (d.max > 1 || this.picked.length || d.min === 0) {
        const b = button('go', () => this.send({ targets: this.picked }), this.picked.length ? `Go: ${this.picked.map((p) => this.unit(p)?.name).join(', ')}` : 'No target');
        b.disabled = !ready;
        row.append(b);
      }
    }
    if (d.kind === 'area') {
      const b = button('go', () => this.areaAt >= 0 && this.send({ area: this.areaAt }), 'Go');
      b.disabled = this.areaAt < 0;
      row.append(b);
    }
    if (d.kind === 'cell' && d.skip) row.append(button('', () => this.send({ skip: true }), 'Stay put'));
    if (d.kind !== 'area') for (const x of d.extras ?? []) row.append(button('', () => this.send({ id: x.id }), el('b', '', x.label), x.detail ? el('small', '', x.detail) : null));
    if (d.cancel) row.append(button('', () => this.back(), 'Cancel'));
    return [el('p', 'detail', how), row];
  }

  // ------------------------------------------------------------------ hints

  private hint(): void {
    if (this.busy || !this.runner.decision) return;
    this.hinted = this.hinted ? null : this.runner.hint();
    this.renderCommand();
    this.refreshBoard();
  }

  private takeHint(): void {
    const a = this.hinted;
    if (a) this.send(a);
  }

  private describe(a: Answer, d: Decision): string {
    const name = (id: string): string => this.unit(id)?.name ?? id;
    if ('move' in a) return 'walk to the square marked with dots.';
    if ('action' in a) return `use ${d.kind === 'turn' ? d.actions.find((x) => x.id === a.action)?.name : a.action}.`;
    if ('end' in a) return 'end the turn here.';
    if ('targets' in a) return a.targets.length ? `go for ${a.targets.map(name).join(' and ')}.` : 'no target.';
    if ('cell' in a) return 'pick the marked square.';
    if ('area' in a) return `catch ${d.kind === 'area' ? d.areas[a.area]?.hits.map(name).join(', ') : ''}.`;
    if ('boost' in a) return d.kind === 'boost' && Object.values(a.boost).some(Boolean) ? `add ${d.options.filter((o) => a.boost[o.id]).map((o) => o.label).join(' and ')}.` : 'keep the roll as it is.';
    if ('id' in a) return d.kind === 'pickActor' ? `let ${name(a.id)} go next.` : `${d.kind === 'choose' ? d.options.find((o) => o.id === a.id)?.label : a.id}.`;
    return 'skip this.';
  }

  // ------------------------------------------------------------------ board marks and the info card

  private refreshBoard(): void {
    const m: Marks = noMarks();
    const d = this.busy ? null : this.runner.decision;
    const at = this.preview ?? this.hover;
    if (this.device === 'keys' || this.device === 'pad') m.cursor = this.hover;
    if (d?.kind === 'pickActor') m.options = d.options;
    if (d?.kind === 'turn') {
      m.moves = d.moves.map((x) => ({ x: x.x, y: x.y, warn: !!x.warn }));
      const u = at && this.unitAt(at);
      const mv = at && d.moves.find((x) => same(x, at));
      if (u && u.side === 'foes') {
        const p = this.plan(u.id);
        if (p) {
          m.picked = [u.id];
          if (p.move) {
            m.path = p.move.path;
            m.ghost = p.move;
          }
        }
      } else if (mv) {
        m.path = mv.path;
        m.ghost = mv;
      }
    }
    if (d?.kind === 'targets') {
      m.options = d.options.map((x) => x.id);
      m.picked = [...this.picked];
      const u = at && this.unitAt(at);
      if (u && m.options.includes(u.id)) m.picked.push(u.id);
    }
    if (d?.kind === 'cell') {
      m.cells = d.cells.map((c) => ({ x: c.x, y: c.y, bad: !!c.bad }));
      if (at && d.cells.some((c) => same(c, at))) m.ghost = at;
      if (d.from) m.picked = [d.from];
    }
    if (d?.kind === 'area') {
      const a = d.areas[this.areaAt];
      if (a) {
        m.area = a.cells;
        m.picked = a.hits;
      } else m.cells = this.anyArea(d);
    }
    if (d && this.hinted) {
      const h = this.hinted;
      if ('move' in h && d.kind === 'turn') {
        const mv = d.moves.find((x) => same(x, h.move));
        if (mv) {
          m.path = mv.path;
          m.ghost = mv;
        }
      }
      if ('targets' in h) m.picked = h.targets;
      if ('cell' in h) m.ghost = h.cell;
      if ('area' in h && d.kind === 'area') m.area = d.areas[h.area]?.cells ?? [];
      if ('id' in h && d.kind === 'pickActor') m.picked = [h.id];
    }
    this.scene.setMarks(m);
    if (!d) this.hideTip();
    else if (this.inspecting) this.showUnit(this.inspecting);
    else this.boardTip(d, at);
  }

  private areaCells: { d: Decision; cells: Pt[] } | null = null;
  private anyArea(d: Extract<Decision, { kind: 'area' }>): Pt[] {
    if (this.areaCells?.d !== d) this.areaCells = { d, cells: [...new Map(d.areas.flatMap((a) => a.cells).map((c) => [`${c.x},${c.y}`, c])).values()] };
    return this.areaCells.cells;
  }

  private tipFor: string | null = null;
  private setTip(id: string, near: Pt | null, ...kids: Array<Node | null>): void {
    this.tipFor = id;
    this.tip.replaceChildren(...kids.filter((k): k is Node => k !== null));
    const low = near ? this.scene.place(near).y / this.dpr() > this.board.clientHeight * 0.45 : false;
    this.tip.className = `tip on${low ? ' up' : ''}`;
  }
  private hideTip(): void {
    this.tipFor = null;
    this.tip.className = 'tip';
  }

  private boardTip(d: Decision, at: Pt | null): void {
    const u = at ? this.unitAt(at) : undefined;
    if (d.kind === 'turn' && u?.side === 'foes') {
      const p = this.plan(u.id);
      if (!p) return this.showUnit(u.id, true);
      const steps = p.move ? `Walk ${p.move.cost}, then ${p.name}` : p.name;
      return this.setTip(
        u.id, at,
        el('h3', '', u.name),
        this.unitLine(u),
        el('p', 'do', steps),
        p.move?.warn ? el('p', 'warn', `! ${p.move.warn}`) : null,
        ...this.oddsLines(p.target),
        this.device === 'touch' ? button('go', () => this.attack(u.id), p.move ? 'Walk and attack' : 'Attack') : null,
      );
    }
    if (d.kind === 'turn' && at) {
      const mv = d.moves.find((x) => same(x, at));
      if (mv?.warn) return this.setTip('move', at, el('p', 'warn', `! ${mv.warn}`), this.device === 'touch' ? button('go', () => this.send({ move: { x: mv.x, y: mv.y } }), 'Go anyway') : null);
    }
    if (d.kind === 'targets' && u) {
      const o = d.options.find((x) => x.id === u.id);
      if (o)
        return this.setTip(u.id, at, el('h3', '', u.name), this.unitLine(u), ...this.oddsLines(o), this.device === 'touch' && d.max === 1 ? button('go', () => this.send({ targets: [u.id] }), 'Go') : null);
    }
    if (d.kind === 'cell' && at) {
      const c = d.cells.find((x) => same(x, at));
      if (c?.note) return this.setTip('cell', at, el('p', c.bad ? 'warn' : 'do', c.note), this.device === 'touch' ? button('go', () => this.send({ cell: { x: c.x, y: c.y } }), 'Go') : null);
    }
    if (d.kind === 'area' && this.areaAt >= 0) {
      const a = d.areas[this.areaAt];
      if (a) return this.setTip('area', a.at, el('p', 'do', `Hits ${a.hits.map((h) => this.unit(h)?.name).join(', ')}`));
    }
    if (u) return this.showUnit(u.id, true);
    this.hideTip();
  }

  private unitLine(u: UnitView): HTMLElement {
    return el('p', 'line', `${u.facts[0]?.label ?? 'HP'} ${u.facts[0]?.value ?? `${u.hp}/${u.maxHp}`}${u.statuses.length ? `. ${u.statuses.map((s) => s.name).join(', ')}` : ''}`);
  }

  private oddsLines(t: TargetOption): HTMLElement[] {
    const out = (t.notes ?? []).map((n) => el('p', 'note', n));
    if (t.odds)
      out.push(
        el('div', 'odds', ...t.odds.map((o) => {
          const bar = el('i', '');
          bar.style.width = pct(o.chance);
          return el('div', '', el('span', 'c', bar, el('b', '', pct(o.chance))), el('span', '', o.result));
        })),
      );
    return out;
  }

  private showAction(a: ActionView, confirm = false): void {
    this.setTip(
      a.id, null,
      el('h3', '', a.name),
      el('p', 'line', `${SLOT_NAMES[a.slot]}${a.cost ? `, ${a.cost}` : ''}${a.range ? `. ${a.range}` : ''}`),
      a.why ? el('p', 'warn', a.why) : null,
      ...a.text.map((t) => el('p', '', t)),
      confirm ? button('go', () => this.send({ action: a.id }), 'Use it') : null,
    );
  }

  private showUnit(id: string, short = false): void {
    const u = this.unit(id);
    if (!u) return;
    this.setTip(
      `unit:${id}`, short ? u : null,
      el('h3', '', u.name),
      el('p', 'line', u.title),
      ...(short ? [this.unitLine(u)] : u.facts.map((f) => el('p', 'fact', el('small', '', f.label), ` ${f.value}`))),
      ...(short ? [] : u.counters.map((c) => el('p', '', el('b', '', `${c.name} ${c.value}: `), c.text))),
      ...(short ? [] : u.statuses.map((s) => el('p', s.good ? 'note' : 'warn', el('b', '', `${s.name}: `), s.text))),
      ...(short ? [] : u.traits.map((t) => el('p', '', el('b', '', `${t.name}: `), t.text))),
      short ? null : button('', () => this.closeInspect(), 'Close'),
    );
    if (!short) this.tip.classList.add('full');
  }

  private inspect(id: string): void {
    if (this.busy) return;
    this.inspecting = this.inspecting === id ? null : id;
    this.refreshBoard();
  }
  private closeInspect(): void {
    this.inspecting = null;
    this.preview = null;
    this.refreshBoard();
  }

  // ------------------------------------------------------------------ picking on the board

  private attack(id: string): void {
    const p = this.plan(id);
    const d = this.runner.decision;
    if (!p || d?.kind !== 'turn') return;
    const aim: Step = (x) => {
      if (x.kind !== 'targets' || !x.options.some((o) => o.id === id)) return null;
      if (x.max > 1 && x.options.length > 1) {
        this.wanted = id;
        return null;
      }
      return { targets: [id] };
    };
    const act: Step = (x) => (x.kind === 'turn' && x.actor === d.actor && x.actions.some((a) => a.id === p.action && a.enabled) ? { action: p.action } : null);
    if (p.move) this.send({ move: { x: p.move.x, y: p.move.y } }, [act, aim]);
    else this.send({ action: p.action }, [aim]);
  }

  /** `sure` is false for the first tap of a finger, which only previews anything that matters. */
  private pick(at: Pt, sure: boolean): void {
    const d = this.runner.decision;
    if (this.busy || !d) return;
    if (this.inspecting) {
      this.closeInspect();
      return;
    }
    const again = same(at, this.preview);
    const go = sure || again;
    const u = this.unitAt(at);
    const look = (): void => {
      this.preview = at;
      this.refreshBoard();
    };
    if (d.kind === 'pickActor') {
      if (u && d.options.includes(u.id)) this.send({ id: u.id });
      else if (u) this.inspect(u.id);
      return;
    }
    if (d.kind === 'turn') {
      if (u?.side === 'foes') {
        if (go && this.plan(u.id)) this.attack(u.id);
        else if (go) this.inspect(u.id);
        else look();
        return;
      }
      const mv = d.moves.find((x) => same(x, at));
      if (mv && (go || !mv.warn)) this.send({ move: { x: at.x, y: at.y } });
      else if (mv) look();
      else if (u) this.inspect(u.id);
      else {
        this.preview = null;
        this.refreshBoard();
      }
      return;
    }
    if (d.kind === 'targets') {
      if (!u || !d.options.some((o) => o.id === u.id)) {
        if (u) this.inspect(u.id);
        return;
      }
      if (d.max === 1) {
        if (go) this.send({ targets: [u.id] });
        else look();
        return;
      }
      this.picked = this.picked.includes(u.id) ? this.picked.filter((x) => x !== u.id) : [...this.picked, u.id].slice(-d.max);
      this.preview = at;
      if (sure && this.picked.length === d.max) this.send({ targets: this.picked });
      else {
        this.renderCommand();
        this.renderParty();
        this.refreshBoard();
      }
      return;
    }
    if (d.kind === 'cell') {
      const c = d.cells.find((x) => same(x, at));
      if (!c) return;
      if (go || !c.note) this.send({ cell: { x: at.x, y: at.y } });
      else look();
      return;
    }
    if (d.kind === 'area') {
      const cur = d.areas[this.areaAt];
      const inside = cur?.cells.some((c) => same(c, at));
      if (cur && inside && (sure || this.preview)) {
        this.send({ area: this.areaAt });
        return;
      }
      this.aimArea(at, d);
      this.preview = this.areaAt >= 0 ? at : null;
      this.renderCommand();
      this.refreshBoard();
    }
  }

  /** The placement that best covers the pointed square: centered on it first, then the one hitting most. */
  private aimArea(at: Pt, d: Extract<Decision, { kind: 'area' }>): void {
    if (d.areas.length === 1) {
      this.areaAt = 0;
      return;
    }
    let best = -1;
    let score = Infinity;
    d.areas.forEach((a, i) => {
      if (!a.cells.some((c) => same(c, at))) return;
      const cx = a.cells.reduce((n, c) => n + c.x, 0) / a.cells.length;
      const cy = a.cells.reduce((n, c) => n + c.y, 0) / a.cells.length;
      const s = Math.max(Math.abs(cx - at.x), Math.abs(cy - at.y)) - a.hits.length * 0.6;
      if (s < score) {
        score = s;
        best = i;
      }
    });
    this.areaAt = best;
  }

  private point(at: Pt | null): void {
    if (same(at, this.hover) || (!at && !this.hover)) return;
    this.hover = at;
    const d = this.runner.decision;
    if (this.busy || !d) return;
    if (d.kind === 'area' && at) {
      const was = this.areaAt;
      this.aimArea(at, d);
      if ((was < 0) !== (this.areaAt < 0)) this.renderCommand();
    }
    if (this.inspecting) return;
    this.refreshBoard();
  }

  private back(): void {
    const d = this.runner.decision;
    if (this.inspecting) return this.closeInspect();
    if (this.hinted) return this.hint();
    if (this.busy || !d) return;
    if (this.preview) {
      this.preview = null;
      if (d.kind === 'area') this.areaAt = d.areas.length === 1 ? 0 : -1;
      this.renderCommand();
      this.refreshBoard();
    } else if ((d.kind === 'targets' || d.kind === 'cell' || d.kind === 'area') && d.cancel) this.runner.canUndo ? this.undo() : this.send({ cancel: true });
    else if (d.kind === 'cell' && d.skip) this.send({ skip: true });
    else this.undo();
  }

  // ------------------------------------------------------------------ pointer, keys, gamepad

  private dpr(): number {
    return Math.max(1, window.devicePixelRatio || 1);
  }

  private squareOf(e: PointerEvent): Pt | null {
    const r = this.host.getBoundingClientRect();
    return this.scene.pick((e.clientX - r.left) * this.dpr(), (e.clientY - r.top) * this.dpr());
  }

  private pointers(): void {
    const down = new Map<number, { x: number; y: number }>();
    let start: { x: number; y: number } | null = null;
    let moved = false;
    let hold = 0;
    let spread = 0;
    const h = this.host;
    h.addEventListener('contextmenu', (e) => e.preventDefault());
    h.addEventListener('pointerdown', (e) => {
      this.setDevice(e.pointerType === 'mouse' ? 'mouse' : 'touch');
      try {
        h.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 1) {
        start = { x: e.clientX, y: e.clientY };
        moved = false;
        const at = this.squareOf(e);
        clearTimeout(hold);
        hold = window.setTimeout(() => {
          const u = at && this.unitAt(at);
          if (u && !moved) {
            moved = true; // swallow the tap that follows
            this.inspect(u.id);
          }
        }, 480);
      } else {
        moved = true;
        const [a, b] = [...down.values()];
        spread = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
      }
    });
    h.addEventListener('pointermove', (e) => {
      const last = down.get(e.pointerId);
      if (!last) {
        if (e.pointerType === 'mouse') {
          this.setDevice('mouse');
          this.point(this.squareOf(e));
        }
        return;
      }
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      if (start && !moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) > (e.pointerType === 'mouse' ? 5 : 10)) {
        moved = true;
        clearTimeout(hold);
      }
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 2) {
        const [a, b] = [...down.values()];
        const now = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
        if (spread && Math.abs(now - spread) > 45) {
          this.zoomBy(now > spread ? 1 : -1);
          spread = now;
        }
      } else if (moved) this.scene.panBy(dx * this.dpr(), dy * this.dpr());
    });
    const end = (e: PointerEvent): void => {
      clearTimeout(hold);
      if (!down.delete(e.pointerId)) return;
      if (moved || down.size || e.type === 'pointercancel') return;
      const at = this.squareOf(e);
      if (!at) return;
      const u = this.unitAt(at);
      if (e.button === 2) {
        if (u) this.inspect(u.id);
        else this.back();
        return;
      }
      this.pick(at, e.pointerType === 'mouse');
    };
    h.addEventListener('pointerup', end);
    h.addEventListener('pointercancel', end);
    h.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !down.size) this.point(null);
    });
    h.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );
  }

  private setDevice(d: Device): void {
    if (d === this.device) return;
    this.device = d;
    this.root.dataset['device'] = d;
    if (!this.busy) {
      this.renderCommand();
      this.refreshBoard();
    }
  }

  private onCommand(c: Command, from: Device): void {
    this.setDevice(from);
    const dirs: Partial<Record<Command, Pt>> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
    const dir = dirs[c];
    const open = this.cover.classList.contains('on');
    if (open || this.listOpen()) {
      const list = [...(open ? this.cover : this.command).querySelectorAll<HTMLButtonElement>(open ? 'button, a' : '.options button, .options + .row button')];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      if (dir) {
        list[(i + (dir.x + dir.y > 0 ? 1 : -1) + list.length) % list.length]?.focus();
        return;
      }
      if (c === 'ok') {
        (list[i] ?? list[0])?.click();
        return;
      }
      if (open) {
        if ((c === 'back' || c === 'menu') && !this.runner.result) this.closeCover();
        return;
      }
      const slot = /^slot(\d)$/.exec(c);
      if (slot) list[Number(slot[1])]?.click();
    }
    if (c === 'menu') return this.menu();
    if (this.busy) return;
    const d = this.runner.decision;
    if (dir) {
      const from0 = this.hover ?? this.unit(d?.actor ?? '') ?? { x: 0, y: 0 };
      const at = { x: Math.max(0, Math.min(this.scene.cols - 1, from0.x + dir.x)), y: Math.max(0, Math.min(this.scene.rows - 1, from0.y + dir.y)) };
      this.scene.show(at, 1);
      this.preview = null;
      this.point(at);
      return;
    }
    if (c === 'ok' && this.hover) return this.pick(this.hover, true);
    if (c === 'back') return this.back();
    if (c === 'hint') return this.hinted && from === 'pad' ? this.takeHint() : this.hint();
    if (c === 'inspect') {
      const u = this.hover && this.unitAt(this.hover);
      if (u) this.inspect(u.id);
      return;
    }
    if (d?.kind === 'turn') {
      if (c === 'end') return this.endTurn();
      if (c === 'next' || c === 'prev') {
        const n = this.actionOrder.length;
        for (let k = 0; k < n; k++) {
          this.focusAction = (this.focusAction + (c === 'next' ? 1 : -1) + n) % n;
          if (this.focusAction < 0) this.focusAction = n - 1;
          if (this.actionOrder[this.focusAction]?.enabled) break;
        }
        const a = this.actionOrder[this.focusAction];
        this.showBasics = !!a?.tags?.includes('basic');
        this.renderCommand();
        this.command.querySelector('.act.focus')?.scrollIntoView({ block: 'nearest' });
        if (a) this.showAction(a);
        return;
      }
      const slot = /^slot(\d)$/.exec(c);
      const a = this.actionOrder[slot ? Number(slot[1]) : c === 'use' ? this.focusAction : -1];
      if (a) this.useAction(a);
    } else if ((c === 'next' || c === 'prev') && d && (d.kind === 'targets' || d.kind === 'cell')) {
      // Jump between the things that can be picked.
      const spots: Pt[] = d.kind === 'cell' ? d.cells : d.options.flatMap((o) => this.unit(o.id) ?? []);
      const i = spots.findIndex((p) => same(p, this.hover));
      const p = spots[(i + (c === 'next' ? 1 : -1) + spots.length) % spots.length];
      if (p) {
        this.scene.show(p, 1);
        this.point({ x: p.x, y: p.y });
      }
    } else if (c === 'use') this.command.querySelector<HTMLButtonElement>('.go')?.click();
  }

  private listOpen(): boolean {
    const k = this.busy ? undefined : this.runner.decision?.kind;
    return k === 'choose' || k === 'boost' || k === 'pickActor';
  }

  // ------------------------------------------------------------------ size and menu

  private zoomBy(n: number): void {
    const was = this.scene.zoom;
    this.zoomStep += n;
    this.layout();
    if (this.scene.zoom === was) this.zoomStep -= n;
  }

  private layout(): void {
    const w = Math.floor(this.board.clientWidth * this.dpr());
    const h = Math.floor(this.board.clientHeight * this.dpr());
    if (w < 10 || h < 10 || !this.scene.cameras?.main) return;
    // Half a square of the outer wall may fall off each edge if that buys a bigger picture.
    const fit = Math.floor(Math.min(w / ((this.scene.cols - 1) * TILE), h / ((this.scene.rows - 1) * TILE)));
    // Squares stay big enough to hit: about 32 screen points for fingers, 26 for a mouse.
    const least = Math.ceil(((this.device === 'touch' ? 32 : 26) * this.dpr()) / TILE);
    const zoom = Math.max(1, Math.max(fit, least) + this.zoomStep);
    const cam = this.scene.cameras.main;
    const mid = { x: (cam.scrollX + cam.width / this.scene.zoom / 2) / TILE - 0.5, y: (cam.scrollY + cam.height / this.scene.zoom / 2) / TILE - 0.5 };
    this.scene.view(w, h, Math.min(16, zoom));
    this.scene.centerOn(mid);
    this.game.canvas.style.width = `${w / this.dpr()}px`;
    this.game.canvas.style.height = `${h / this.dpr()}px`;
  }

  private closeCover(): void {
    this.cover.classList.remove('on');
    this.cover.replaceChildren();
  }

  private menu(): void {
    if (this.cover.classList.contains('on')) {
      this.closeCover();
      return;
    }
    const pace = el('div', 'row');
    const drawPace = (): void =>
      pace.replaceChildren(
        ...(['slow', 'normal', 'fast'] as const).map((p) =>
          button(this.opts.pace === p ? 'on' : '', () => {
            this.opts.pace = p;
            this.scene.pace = PACES[p];
            store('settings', this.opts);
            drawPace();
          }, p[0]?.toUpperCase() + p.slice(1)),
        ),
      );
    drawPace();
    const ask = button('', () => {
      this.opts.askAll = !this.opts.askAll;
      store('settings', this.opts);
      say();
    });
    const say = (): void => {
      ask.textContent = this.opts.askAll ? '☑ Offer hero tokens on every hit' : '☐ Offer hero tokens on every hit';
    };
    say();
    const log = el('div', 'logcopy', ...[...this.logBox.children].slice(-60).map((c) => c.cloneNode(true)));
    this.cover.replaceChildren(
      el(
        'div', 'sheet',
        el('h2', '', 'Paused'),
        button('go', () => this.closeCover(), 'Back to the fight'),
        el('p', 'line', 'Speed'), pace, ask,
        el('p', 'line', 'How to play'), el('ul', '', ...this.o.mode.howTo.map((t) => el('li', '', t))),
        el('p', 'line', 'What happened so far'), log,
        el('div', 'row', button('', () => this.o.onLeave(), 'Leave (your place is kept)')),
        el('p', 'small', this.o.mode.module.notice),
      ),
    );
    this.cover.classList.add('on');
    log.scrollTop = log.scrollHeight;
    this.cover.querySelector('button')?.focus();
  }
}
