import { button, el } from './dom';
import { spriteCanvas } from './BattleScreen';
import type { FightMode } from './modes';
import { load, store, type FightSave } from './store';

export interface StartChoice {
  party: string[];
  difficulty: string;
  resume?: FightSave;
}

/** Pick 4 to 6 heroes and go, or carry on where you stopped. */
export function startScreen(mode: FightMode, start: (c: StartChoice) => void, switcher?: Node): HTMLElement {
  const last = load<{ party: string[]; difficulty: string }>(`party:${mode.module.id}`);
  const known = new Set(mode.roster.map((h) => h.id));
  const ok = last && last.party.length >= mode.minParty && last.party.length <= mode.maxParty && last.party.every((p) => known.has(p));
  let party = ok ? [...last.party] : [...mode.defaultParty];
  let difficulty = (ok && mode.difficulties.some((d) => d.id === last.difficulty) ? last.difficulty : mode.difficulties[0]?.id) ?? 'standard';

  const heroes = el('div', 'roster');
  const levels = el('div', 'row levels');
  const count = el('p', 'count');
  const go = button('go start', () => {
    store(`party:${mode.module.id}`, { party, difficulty });
    // Party order follows the roster, so the same pick always gives the same fight.
    start({ party: mode.roster.filter((h) => party.includes(h.id)).map((h) => h.id), difficulty });
  }, 'Start the fight');

  const draw = (): void => {
    heroes.replaceChildren(
      ...mode.roster.map((h) => {
        const on = party.includes(h.id);
        const b = button(`card${on ? ' on' : ''}`, () => {
          if (on) party = party.filter((p) => p !== h.id);
          else if (party.length < mode.maxParty) party = [...party, h.id];
          draw();
        }, spriteCanvas(h.sprite), el('span', '', el('b', '', h.name), el('small', '', h.line), el('small', 'job', h.job)), el('i', 'tick', on ? '✓' : ''));
        b.setAttribute('aria-pressed', String(on));
        return b;
      }),
    );
    levels.replaceChildren(
      ...mode.difficulties.map((d) =>
        button(d.id === difficulty ? 'on' : '', () => {
          difficulty = d.id;
          draw();
        }, el('b', '', d.label), el('small', '', d.note)),
      ),
    );
    const n = party.length;
    count.textContent = n < mode.minParty ? `${n} chosen. Pick at least ${mode.minParty}.` : mode.minParty === mode.maxParty ? `${n} heroes` : `${n} heroes. The enemy side grows with your party.`;
    go.disabled = n < mode.minParty;
  };
  draw();

  const save = load<FightSave>(`fight:${mode.module.id}`);
  const resume = save && save.revision === mode.revision && save.battle.answers.length ? button('go resume', () => start({ party: save.party, difficulty: save.difficulty, resume: save }), `Carry on: round ${save.round}, ${save.party.length} heroes`) : null;

  return el(
    'main', 'title',
    el('header', '', el('h1', '', mode.encounterName), el('p', '', `A practice fight for the new engine, played with ${mode.module.name} rules. It belongs to neither story.`), switcher ?? null, resume),
    el('section', '', el('h2', '', mode.minParty === mode.maxParty ? 'Your party' : 'Choose your party'), heroes, count),
    el('section', '', levels, go),
    el('section', 'how', el('h2', '', 'How to play'), el('ul', '', ...mode.howTo.map((t) => el('li', '', t)))),
    el('footer', '', el('p', '', mode.module.notice), el('p', '', 'Fonts: VT323 and Pixelify Sans, SIL Open Font License. Art drawn for this project.')),
  );
}
