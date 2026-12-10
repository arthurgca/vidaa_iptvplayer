// Chromium 69 (VIDAA) ignores flexbox `gap` (Chrome 84+) and `aspect-ratio` (Chrome 88+).
// This check fails any rule that relies on either; grid `gap` (Chrome 66+) is allowed.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GAP = /(?:^|[;{\s])(?:gap|row-gap|column-gap)\s*:/;
const GRID = /(?:^|[;{\s])display\s*:\s*(?:inline-)?grid\b/;
const ASPECT = /(?:^|[;{\s])aspect-ratio\s*:/;

/** Problems in one stylesheet: `{ selector, reason }` for every innermost rule block that needs them. */
export function chromium69Problems(css) {
  const problems = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selector, body] of source.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const name = selector.trim().replace(/\s+/g, ' ');
    if (ASPECT.test(body)) problems.push({ selector: name, reason: 'aspect-ratio' });
    if (GAP.test(body) && !GRID.test(body)) problems.push({ selector: name, reason: /display\s*:\s*(?:inline-)?flex/.test(body) ? 'flex gap' : 'gap outside a grid rule' });
  }
  return problems;
}

async function cssFiles(target) {
  const entries = await readdir(target, { withFileTypes: true }).catch(() => null);
  if (!entries) return [target];
  return entries.filter(entry => entry.isFile() && entry.name.endsWith('.css')).map(entry => path.join(target, entry.name));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const targets = process.argv.slice(2).length ? process.argv.slice(2) : ['dist/assets'];
  let failed = 0, checked = 0;
  for (const target of targets) for (const file of await cssFiles(target)) {
    checked++;
    for (const problem of chromium69Problems(await readFile(file, 'utf8'))) { failed++; console.error(`${file}: ${problem.reason} in "${problem.selector}"`); }
  }
  if (!checked) { console.error('No CSS files found. Run `npm run build` first.'); process.exit(1); }
  if (failed) { console.error(`${failed} Chromium 69 layout problem(s).`); process.exit(1); }
  console.log(`Chromium 69 CSS check passed (${checked} file(s): no flex gap, no aspect-ratio).`);
}
