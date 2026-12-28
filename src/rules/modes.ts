/**
 * The rule modes. Each one plugs into the engine behind the RulesModule interface in
 * core/runner.ts. Draw Steel and D&D 5.5 have playable combat; 4e and PF2e are still to come.
 * Mode-specific text and names live only in content/modes/<mode>/ so a mode can be
 * removed or locked out without touching the story, maps or engine.
 */
export const RULE_MODES = ['4e', 'pf2e', 'drawsteel', 'dnd55'] as const;
export type RuleModeId = (typeof RULE_MODES)[number];

export const RULE_MODE_NAMES: Record<RuleModeId, string> = {
  '4e': 'D&D 4th Edition',
  pf2e: 'Pathfinder 2e',
  drawsteel: 'Draw Steel',
  dnd55: 'D&D 5.5',
};

export function isRuleMode(value: string): value is RuleModeId {
  return (RULE_MODES as readonly string[]).includes(value);
}
