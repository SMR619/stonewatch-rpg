/**
 * Content checks (roadmap 0.6). Every data file must match its schema, ids must be unique
 * and match file names, references must point at files that exist, ink dialogue must
 * compile, and voice lines must match the ink text exactly.
 *
 * Every problem is reported as "<file>: <where>: <what is wrong>" so it is easy to fix.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { Compiler } from 'inkjs/full';

type Json = Record<string, unknown>;

export interface ContentReport {
  errors: string[];
  counts: Record<string, number>;
}

/** Which schema checks which folder. Paths are relative to the content root. */
const FOLDERS: ReadonlyArray<{ dir: string; ext: string; schema: string; kind: string }> = [
  { dir: 'shared/creatures', ext: '.json', schema: 'creature', kind: 'creature' },
  { dir: 'shared/items', ext: '.json', schema: 'item', kind: 'item' },
  { dir: 'modes/4e/monsters', ext: '.json', schema: 'mode-4e-monster', kind: '4e monster' },
  { dir: 'modes/4e/powers', ext: '.json', schema: 'mode-4e-power', kind: '4e power' },
  { dir: 'modes/4e/items', ext: '.json', schema: 'mode-4e-item', kind: '4e item' },
  { dir: 'maps', ext: '.tmj', schema: 'map', kind: 'map' },
];

export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function listFiles(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, ext));
    else if (extname(name) === ext) out.push(full);
  }
  return out;
}

function describe(err: ErrorObject): string {
  const where = err.instancePath === '' ? '(top level)' : err.instancePath;
  switch (err.keyword) {
    case 'required':
      return `${where}: missing required field "${String(err.params['missingProperty'])}"`;
    case 'additionalProperties':
      return `${where}: unknown field "${String(err.params['additionalProperty'])}" (check spelling)`;
    case 'enum':
      return `${where}: must be one of ${JSON.stringify(err.params['allowedValues'])}`;
    case 'const':
      return `${where}: must be ${JSON.stringify(err.params['allowedValue'])}`;
    default:
      return `${where}: ${err.message ?? err.keyword}`;
  }
}

function makeAjv(schemaDir: string): Map<string, ValidateFunction> {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  const addFormats = addFormatsModule as unknown as (a: Ajv2020) => void;
  addFormats(ajv);
  const byName = new Map<string, ValidateFunction>();
  const files = listFiles(schemaDir, '.json');
  for (const f of files) ajv.addSchema(JSON.parse(readFileSync(f, 'utf8')) as Json);
  for (const f of files) {
    const schema = JSON.parse(readFileSync(f, 'utf8')) as Json;
    const name = basename(f, '.schema.json');
    const fn = ajv.getSchema(String(schema['$id']));
    if (fn) byName.set(name, fn);
  }
  return byName;
}

function readJson(file: string, rel: string, errors: string[]): Json | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`${rel}: (top level): must be a JSON object`);
      return undefined;
    }
    return value as Json;
  } catch (e) {
    errors.push(`${rel}: not valid JSON: ${(e as Error).message}`);
    return undefined;
  }
}

function mapId(doc: Json): string | undefined {
  const props = doc['properties'];
  if (!Array.isArray(props)) return undefined;
  const p = props.find((x) => typeof x === 'object' && x !== null && (x as Json)['name'] === 'id') as Json | undefined;
  return typeof p?.['value'] === 'string' ? p['value'] : undefined;
}

interface InkLine {
  id: string;
  speaker: string;
  text: string;
  file: string;
  lineNo: number;
}

/** Reads #line: / #speaker: tags straight from the ink source, so every branch is covered. */
function scanInk(source: string, rel: string, errors: string[]): InkLine[] {
  const lines: InkLine[] = [];
  source.split(/\r?\n/).forEach((raw, i) => {
    const lineNo = i + 1;
    const code = raw.replace(/\/\/.*$/, '');
    if (!code.includes('#line:')) return;
    const isChoice = /^\s*[*+]/.test(code);
    if (isChoice) {
      errors.push(`${rel}:${lineNo}: player choices are not voiced, so they can't carry a #line: tag`);
      return;
    }
    const hashAt = code.indexOf('#');
    const text = code.slice(0, hashAt).replace(/^\s*-?\s*/, '').trim();
    const tags = code.slice(hashAt).split('#').map((t) => t.trim()).filter(Boolean);
    const id = tags.find((t) => t.startsWith('line:'))?.slice(5).trim() ?? '';
    const speaker = tags.find((t) => t.startsWith('speaker:'))?.slice(8).trim() ?? '';
    if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(id)) errors.push(`${rel}:${lineNo}: line id "${id}" must be snake_case`);
    if (!speaker) errors.push(`${rel}:${lineNo}: voiced line ${id} needs a #speaker: tag`);
    if (!text) errors.push(`${rel}:${lineNo}: voiced line ${id} has no text`);
    lines.push({ id, speaker, text, file: rel, lineNo });
  });
  return lines;
}

export function validateContent(contentRoot: string, schemaDir = join(contentRoot, 'schemas')): ContentReport {
  const errors: string[] = [];
  const counts: Record<string, number> = {};
  const validators = makeAjv(schemaDir);
  const ids = new Map<string, Map<string, string>>(); // kind -> id -> file
  const docs = new Map<string, Array<{ doc: Json; rel: string }>>();

  for (const folder of FOLDERS) {
    const validate = validators.get(folder.schema);
    if (!validate) {
      errors.push(`schemas: missing ${folder.schema}.schema.json`);
      continue;
    }
    const seen = new Map<string, string>();
    ids.set(folder.kind, seen);
    docs.set(folder.kind, []);
    for (const file of listFiles(join(contentRoot, folder.dir), folder.ext)) {
      const rel = relative(contentRoot, file);
      const doc = readJson(file, rel, errors);
      if (!doc) continue;
      if (!validate(doc)) {
        for (const err of validate.errors ?? []) errors.push(`${rel}: ${describe(err)}`);
        continue;
      }
      const id = folder.kind === 'map' ? mapId(doc) : String(doc['id']);
      const expected = basename(file, folder.ext);
      if (id !== expected) errors.push(`${rel}: id "${String(id)}" must match the file name "${expected}"`);
      if (id && seen.has(id)) errors.push(`${rel}: id "${id}" is already used by ${seen.get(id)}`);
      if (id) seen.set(id, rel);
      docs.get(folder.kind)?.push({ doc, rel });
    }
    counts[folder.kind] = seen.size;
  }

  // Cross references.
  const has = (kind: string, id: unknown): boolean => typeof id === 'string' && (ids.get(kind)?.has(id) ?? false);
  const creatures = new Map((docs.get('creature') ?? []).map(({ doc }) => [String(doc['id']), doc]));
  for (const { doc, rel } of docs.get('4e monster') ?? []) {
    if (!has('creature', doc['creature'])) errors.push(`${rel}: /creature: no shared creature "${String(doc['creature'])}"`);
    else if (creatures.get(String(doc['creature']))?.['aiRole'] !== doc['role'])
      errors.push(`${rel}: /role: "${String(doc['role'])}" doesn't match the creature's aiRole "${String(creatures.get(String(doc['creature']))?.['aiRole'])}"`);
    for (const [i, p] of (doc['powers'] as unknown[]).entries())
      if (!has('4e power', p)) errors.push(`${rel}: /powers/${i}: no 4e power "${String(p)}"`);
  }
  for (const { doc, rel } of docs.get('4e item') ?? []) {
    if (!has('item', doc['item'])) errors.push(`${rel}: /item: no shared item "${String(doc['item'])}"`);
    if (doc['power'] !== undefined && !has('4e power', doc['power'])) errors.push(`${rel}: /power: no 4e power "${String(doc['power'])}"`);
  }

  // Dialogue: ink must compile; voiced line ids must be unique.
  const inkLines = new Map<string, InkLine>();
  const inkFiles = listFiles(join(contentRoot, 'dialogue'), '.ink');
  for (const file of inkFiles) {
    const rel = relative(contentRoot, file);
    const source = readFileSync(file, 'utf8');
    const compiler = new Compiler(source);
    try {
      compiler.Compile();
    } catch {
      /* errors are collected below */
    }
    for (const e of compiler.errors) errors.push(`${rel}: ink error: ${e}`);
    for (const line of scanInk(source, rel, errors)) {
      const prev = inkLines.get(line.id);
      if (prev) errors.push(`${rel}:${line.lineNo}: line id ${line.id} is already used at ${prev.file}:${prev.lineNo}`);
      else inkLines.set(line.id, line);
    }
  }
  counts['dialogue file'] = inkFiles.length;

  // Voice manifest must agree with the ink.
  const voicePath = join(contentRoot, 'voice', 'lines.json');
  if (existsSync(voicePath)) {
    const rel = relative(contentRoot, voicePath);
    const manifest = readJson(voicePath, rel, errors);
    const validate = validators.get('voice-lines');
    if (manifest && validate && !validate(manifest)) {
      for (const err of validate.errors ?? []) errors.push(`${rel}: ${describe(err)}`);
    } else if (manifest) {
      const speakers = new Set((manifest['speakers'] as Json[]).map((s) => String(s['id'])));
      const seen = new Set<string>();
      for (const [i, entry] of (manifest['lines'] as Json[]).entries()) {
        const id = String(entry['id']);
        const at = `${rel}: /lines/${i} (${id})`;
        if (seen.has(id)) errors.push(`${at}: listed twice`);
        seen.add(id);
        if (!speakers.has(String(entry['speaker']))) errors.push(`${at}: speaker "${String(entry['speaker'])}" is not in the speakers list`);
        const ink = inkLines.get(id);
        if (!ink) {
          errors.push(`${at}: no ink line has this id`);
          continue;
        }
        if (ink.speaker !== entry['speaker']) errors.push(`${at}: speaker is "${String(entry['speaker'])}" but the ink says "${ink.speaker}"`);
        if (ink.text !== entry['text']) errors.push(`${at}: text differs from ${ink.file}:${ink.lineNo}`);
        if (textHash(ink.text) !== entry['textHash']) errors.push(`${at}: textHash is out of date, so the recording no longer matches the script`);
      }
      counts['voice line'] = seen.size;
    }
  }

  return { errors, counts };
}
