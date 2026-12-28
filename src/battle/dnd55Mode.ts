import heroes from '../../content/modes/dnd55/heroes.json';
import yard from '../../packs/practice-yard/yard-dnd55.json';
import { dnd55 } from '../rules/dnd55';
import type { Dnd55Setup, Encounter } from '../rules/dnd55/sim';
import type { FightMode } from './modes';

const JOBS: Record<string, string> = {
  fighter: 'Big sword, thick armor, two actions once',
  rogue: 'Strikes from hiding, then vanishes again',
  cleric: 'Heals, blesses and calls down light',
  wizard: 'Fire, sleep and darts that never miss',
};

export const dnd55Fight: FightMode<Dnd55Setup> = {
  module: dnd55,
  revision: 1,
  roster: heroes.items.map((h) => ({ id: h.id, name: h.name, line: `${h.species} ${h.class}, level ${h.level}`, job: JOBS[h.id] ?? '', sprite: h.sprite })),
  minParty: 4,
  maxParty: 4,
  defaultParty: heroes.items.map((h) => h.id),
  difficulties: [
    { id: 'standard', label: 'Standard', note: 'A boss and six goblins: an easy fight by the book' },
    { id: 'hard', label: 'Hard', note: 'Two more archers. Expect to lose someone' },
  ],
  setup: (party, difficulty) => ({ encounter: yard as unknown as Encounter, heroes: party, hard: difficulty === 'hard' }),
  encounterName: yard.name,
  slotNames: { main: 'Action', maneuver: 'Bonus action', move: 'Move', free: 'Free' },
  won: 'The yard is yours',
  lost: 'The goblins hold the yard. Try again, or lean on the Hint button.',
  howTo: [
    'Everyone acts in the order they rolled. On a turn a hero can move, take one action and one bonus action, in any order.',
    'Click a blue square to walk there. Click an enemy to attack it; the hero walks into reach first if needed.',
    'Spells and special moves are the buttons at the bottom. Only one spell slot can be used each turn.',
    'A hero at 0 Hit Points is not dead yet: any healing gets them back up.',
    'Stuck? Hint suggests a move and can play it for you.',
  ],
};
