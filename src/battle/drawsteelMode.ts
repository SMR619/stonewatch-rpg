import heroes from '../../content/modes/drawsteel/heroes.json';
import yard from '../../packs/practice-yard/yard-drawsteel.json';
import { drawSteel } from '../rules/drawsteel';
import type { DrawSteelSetup, Encounter } from '../rules/drawsteel/sim';
import type { FightMode } from './modes';

const JOBS: Record<string, string> = {
  tactician: 'Holds the line, gives allies extra attacks',
  fury: 'Hits hard, throws enemies around',
  conduit: 'Heals, blesses and curses from range',
  shadow: 'Teleports in, strikes and slips away',
  elementalist: 'Burns groups from a distance',
  censor: 'Judges one enemy and pins it down',
};

export const drawSteelFight: FightMode<DrawSteelSetup> = {
  module: drawSteel,
  revision: 1,
  roster: heroes.items.map((h) => ({ id: h.id, name: h.name, line: `${h.ancestry} ${h.className}`, job: JOBS[h.id] ?? '', sprite: h.sprite })),
  minParty: 4,
  maxParty: 6,
  defaultParty: ['tactician', 'fury', 'conduit', 'shadow'],
  difficulties: [
    { id: 'standard', label: 'Standard', note: "The book's normal fight for your party size" },
    { id: 'hard', label: 'Hard', note: 'Two more groups of goblins' },
  ],
  setup: (party, difficulty) => ({ encounter: yard as unknown as Encounter, heroes: party, threat: difficulty === 'hard' ? 2 : 0 }),
  encounterName: yard.name,
  slotNames: { main: 'Main', maneuver: 'Maneuver', move: 'Move', free: 'Free' },
  usesMain: 'uses your main',
  askLabel: 'Offer hero tokens on every hit',
  won: 'The yard is yours',
  lost: 'The goblins hold the yard. Try another party, or lean on the Hint button.',
  howTo: [
    'Each turn a hero gets one move, one maneuver and one main action, in any order.',
    'Click a blue square to walk there. Click an enemy to attack it; the hero walks into reach first if needed.',
    'Bigger moves are the buttons at the bottom. Some cost a resource that builds up every turn.',
    'Stuck? Hint suggests a move and can play it for you.',
  ],
};
