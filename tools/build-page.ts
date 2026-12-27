/**
 * Packs the practice fight into one self-contained HTML file (code, fonts, data and all), so it can be
 * opened anywhere or published as a single private page: npm run page
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build, type Rollup } from 'vite';

const ABOUT =
  'Practice Yard: a small turn-based tactics fight on a top-down pixel grid, in the style of the old Gold Box games. Pick a party of 4 to 6 heroes and fight goblins with Draw Steel rules, or take four ready-made heroes through it with D&D 5.5 rules. Works with mouse, touch, keyboard and gamepad, and remembers your place.';

const out = (await build({
  configFile: false,
  base: './',
  logLevel: 'warn',
  build: { target: 'es2022', write: false, assetsInlineLimit: 100_000_000, cssCodeSplit: false, modulePreload: false, chunkSizeWarningLimit: 9999, rollupOptions: { input: 'fight.html' } },
})) as Rollup.RollupOutput;

let js = '';
let css = '';
for (const f of out.output) {
  if (f.type === 'chunk') js += f.code;
  else if (f.fileName.endsWith('.css')) css += String(f.source);
  else if (!f.fileName.endsWith('.html')) throw new Error(`${f.fileName} was not packed into the page`);
}
const html = readFileSync('fight.html', 'utf8')
  .replace('</title>', () => `</title>\n    <meta name="claude:search" content="${ABOUT.replaceAll('&', '&amp;')}" />\n    <style>${css}</style>`)
  .replace(/<script type="module" src="[^"]*"><\/script>/, () => `<script type="module">${js.replaceAll('</script', '<\\/script')}</script>`);
rmSync('dist-page', { recursive: true, force: true });
mkdirSync('dist-page');
writeFileSync('dist-page/index.html', html);
console.log(`dist-page/index.html: ${(html.length / 1024 / 1024).toFixed(2)} MB`);
