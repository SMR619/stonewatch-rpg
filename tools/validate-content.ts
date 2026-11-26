/** Command line: npm run content. Exits with code 1 if any content file is wrong. */
import { resolve } from 'node:path';
import { validateContent } from './content/validate';

const root = resolve(process.argv[2] ?? 'content');
const { errors, counts } = validateContent(root);
const summary = Object.entries(counts).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');
if (errors.length > 0) {
  console.error(`Content check FAILED with ${errors.length} problem(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`Content check passed: ${summary}.`);
