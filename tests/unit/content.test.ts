import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateContent } from '../../tools/content/validate';
import { checkEncounter, validatePacks } from '../../tools/content/validate-packs';
import yard from '../../packs/practice-yard/yard-dnd55.json';

const REAL = resolve('content');
let dirs: string[] = [];

/** Copies the real content to a temp folder, applies one change, and runs the checks. */
function checkWith(change: (root: string) => void): string[] {
  const root = mkdtempSync(join(tmpdir(), 'content-'));
  dirs.push(root);
  cpSync(REAL, root, { recursive: true });
  change(root);
  return validateContent(root).errors;
}

function editJson(root: string, rel: string, edit: (doc: any) => void): void {
  const file = join(root, rel);
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  edit(doc);
  writeFileSync(file, JSON.stringify(doc));
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const MONSTER = 'modes/4e/monsters/kholo_raider_4e.json';

describe('content checks', () => {
  it('pass on the real content', () => {
    expect(validateContent(REAL).errors).toEqual([]);
  });

  it('reject a wrong type with the file and field named', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.defenses.ac = 'seventeen')));
    expect(errors).toContain(`${MONSTER}: /defenses/ac: must be integer`);
  });

  it('reject a missing required field', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => delete d.hp));
    expect(errors).toContain(`${MONSTER}: (top level): missing required field "hp"`);
  });

  it('reject a misspelled field', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.speeed = 6)));
    expect(errors).toContain(`${MONSTER}: (top level): unknown field "speeed" (check spelling)`);
  });

  it('reject a value outside the allowed list', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.rank = 'boss')));
    expect(errors).toContain(`${MONSTER}: /rank: must be one of ["minion","standard","elite","solo"]`);
  });

  it('reject a link to a power that does not exist', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.powers = ['no_such_power'])));
    expect(errors).toContain(`${MONSTER}: /powers/0: no 4e power "no_such_power"`);
  });

  it('reject a stat block whose role disagrees with the shared creature', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.role = 'brute')));
    expect(errors).toContain(`${MONSTER}: /role: "brute" doesn't match the creature's aiRole "skirmisher"`);
  });

  it('reject an id that does not match the file name', () => {
    const errors = checkWith((r) => editJson(r, MONSTER, (d) => (d.id = 'kholo_raider_old')));
    expect(errors).toContain(`${MONSTER}: id "kholo_raider_old" must match the file name "kholo_raider_4e"`);
  });

  it('reject broken JSON', () => {
    const errors = checkWith((r) => writeFileSync(join(r, MONSTER), '{ "id": '));
    expect(errors.some((e) => e.startsWith(`${MONSTER}: not valid JSON`))).toBe(true);
  });

  it('reject ink that does not compile', () => {
    const errors = checkWith((r) => writeFileSync(join(r, 'dialogue/broken.ink'), '=== start ===\n-> nowhere\n'));
    expect(errors.some((e) => e.startsWith('dialogue/broken.ink: ink error:'))).toBe(true);
  });

  it('flag a voice line whose script text changed after recording', () => {
    const errors = checkWith((r) => {
      const f = join(r, 'dialogue/test_gate_guard.ink');
      writeFileSync(f, readFileSync(f, 'utf8').replace('Then speak it quickly.', 'Then speak quickly.'));
    });
    expect(errors).toContain('voice/lines.json: /lines/1 (test_guard_002): text differs from dialogue/test_gate_guard.ink:6');
    expect(errors).toContain(
      'voice/lines.json: /lines/1 (test_guard_002): textHash is out of date, so the recording no longer matches the script',
    );
  });

  it('reject a voice tag on a player choice', () => {
    const errors = checkWith((r) => {
      const f = join(r, 'dialogue/test_gate_guard.ink');
      writeFileSync(f, readFileSync(f, 'utf8').replace('[We bring word from the road.]', '[We bring word.] #line:test_pc_001 #speaker:narrator'));
    });
    expect(errors).toContain("dialogue/test_gate_guard.ink:5: player choices are not voiced, so they can't carry a #line: tag");
  });

  it('reject a map with the wrong tile size', () => {
    const errors = checkWith((r) => editJson(r, 'maps/test_corridor.tmj', (d) => (d.tilewidth = 32)));
    expect(errors).toContain('maps/test_corridor.tmj: /tilewidth: must be 16');
  });
});

describe('content packs', () => {
  const known = new Set(['goblin_boss', 'goblin_warrior', 'goblin_minion']);
  const broken = (edit: (e: any) => void): string[] => {
    const e = JSON.parse(JSON.stringify(yard));
    edit(e);
    return checkEncounter(e, known, 'yard');
  };
  it('pass on the real packs', () => {
    expect(validatePacks(resolve('.')).errors).toEqual([]);
    expect(broken(() => undefined)).toEqual([]);
  });
  it('refuse any private pack file that git would publish', () => {
    expect(validatePacks(resolve('.'), ['packs-private/some-game/pack.json']).errors[0]).toMatch(/must never be in the repository/);
  });
  it('name the square when someone starts in a wall, off the map or on someone else', () => {
    expect(broken((e) => (e.foes[0].at = [0, 0]))).toEqual(['yard: goblin_boss starts at 0,0, which is wall']);
    expect(broken((e) => (e.foes[0].at = [99, 0]))[0]).toMatch(/off the map/);
    expect(broken((e) => (e.foes[1].at = e.foes[0].at))[0]).toMatch(/both start at/);
  });
  it('catch unknown monsters and crooked maps', () => {
    expect(broken((e) => (e.foes[0].monster = 'owlbear'))[0]).toMatch(/no monster "owlbear"/);
    expect(broken((e) => (e.map[3] += '#'))[0]).toMatch(/row 3 has 21 squares/);
  });
});
