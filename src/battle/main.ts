import '@fontsource/vt323/latin-400.css';
import '@fontsource/pixelify-sans/latin-600.css';
import './battle.css';
import { BattleScreen } from './BattleScreen';
import { dnd55Fight } from './dnd55Mode';
import { button, el } from './dom';
import { drawSteelFight } from './drawsteelMode';
import type { FightMode } from './modes';
import { startScreen, type StartChoice } from './StartScreen';
import { load, store } from './store';

const MODES: FightMode[] = [drawSteelFight as unknown as FightMode, dnd55Fight as unknown as FightMode];

const root = document.getElementById('app') ?? document.body;
let screen: BattleScreen | null = null;

function seed(): number {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return n[0] ?? Date.now() >>> 0;
}

function showStart(mode: FightMode): void {
  screen?.destroy();
  screen = null;
  store('mode', mode.module.id);
  const switcher = el('div', 'row modes', ...MODES.map((m) => {
    const b = button(m === mode ? 'on' : '', () => showStart(m), m.module.name);
    b.setAttribute('aria-pressed', String(m === mode));
    return b;
  }));
  root.replaceChildren(startScreen(mode, (c) => fight(mode, c), switcher));
  scrollTo(0, 0);
}

function fight(mode: FightMode, c: StartChoice): void {
  screen?.destroy();
  screen = null;
  const make = (s: number, answers?: StartChoice['resume']): BattleScreen =>
    new BattleScreen({
      mode,
      party: c.party,
      difficulty: c.difficulty,
      seed: s,
      ...(answers ? { answers: answers.battle.answers } : {}),
      onLeave: () => showStart(mode),
      onAgain: () => fight(mode, { party: c.party, difficulty: c.difficulty }),
    });
  try {
    screen = make(c.resume?.battle.seed ?? seed(), c.resume);
  } catch (e) {
    if (!c.resume) throw e;
    // A save from an older build that no longer replays: drop it and start clean.
    store(`fight:${mode.module.id}`, null);
    screen = make(seed());
  }
  root.replaceChildren(screen.root);
}

const first = MODES.find((m) => m.module.id === load<string>('mode')) ?? MODES[0];
if (first) showStart(first);

// For automated tests.
(window as unknown as { __FIGHT__: () => BattleScreen | null }).__FIGHT__ = () => screen;
