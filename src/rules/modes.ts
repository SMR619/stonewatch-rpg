/**
 * The three rule modes. Each mode will plug into the engine behind one RulesModule
 * interface (roadmap step 1.2). No rules are coded yet: the 4e books are needed first.
 * Mode-specific text and names live only in content/modes/<mode>/ so a mode can be
 * removed or locked out without touching the story, maps or engine.
 */
export const RULE_MODES = ['4e', 'pf2e', 'drawsteel'] as const;
export type RuleModeId = (typeof RULE_MODES)[number];

export const RULE_MODE_NAMES: Record<RuleModeId, string> = {
  '4e': 'D&D 4th Edition',
  pf2e: 'Pathfinder 2e',
  drawsteel: 'Draw Steel',
};

export function isRuleMode(value: string): value is RuleModeId {
  return (RULE_MODES as readonly string[]).includes(value);
}
