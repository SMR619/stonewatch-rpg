import { describe, expect, it } from 'vitest';
import { RULE_MODES, RULE_MODE_NAMES, isRuleMode } from '../../src/rules/modes';

describe('rule modes', () => {
  it('has exactly the four planned modes', () => {
    expect([...RULE_MODES]).toEqual(['4e', 'pf2e', 'drawsteel', 'dnd55']);
    for (const m of RULE_MODES) expect(RULE_MODE_NAMES[m]).toBeTruthy();
  });
  it('rejects unknown modes', () => {
    expect(isRuleMode('4e')).toBe(true);
    expect(isRuleMode('5e')).toBe(false);
  });
});
