// The first load's budget: what the page asks for before it draws, compressed (gzip -9, as the edge's brotli is a little smaller still),
// from the build's own lists (`.bloom/build-dom/preload.json`: the entry's chunks and each route's). The entry's static closure is every
// page's; each route adds its screen's chunks. The root layout and the screens keep what their first frame does not draw behind
// `import lazy` (the settings dialog, the root's sheets, Clips' and a video's rails, a topic's widgets, the highlight editor, a profile's
// Jobs and Shop…): a static import of one of them pulls its whole tree back into every first load, and this says so before release.
//
//   node deploy/web/check-first-load.mjs <dist> <preload.json>
//
// Measured 2026-12-11: the shell 583 → 462 KB, home 605 → 563, a post 588 → 537, a profile 639 → 599 (mention.org on a throttled 4G paints
// after the shell and the route's chunks arrive; every 100 KB is about half a second there).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const BUDGET_KB = { shell: 490, home: 620, p: 620, profile: 620 };

const [dist, lists] = process.argv.slice(2);
const preload = JSON.parse(fs.readFileSync(lists, 'utf8'));
const sizes = new Map();
const gzip = (file) => {
  if (!sizes.has(file))
    sizes.set(file, zlib.gzipSync(fs.readFileSync(path.join(dist, file)), { level: 9 }).length);
  return sizes.get(file);
};
const closure = (starts) => {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = fs.readFileSync(path.join(dist, file), 'utf8');
    for (const [, next] of code.matchAll(
      /(?:import|export)\s*(?:[^'"()]*?from\s*)?["']\.\/([^"']+\.js)["']/g,
    ))
      visit(next);
  };
  for (const file of starts) visit(file);
  return seen;
};
const kb = (files) => Math.round([...files].reduce((sum, file) => sum + gzip(file), 0) / 1024);

let over = false;
for (const [name, budget] of Object.entries(BUDGET_KB)) {
  const starts = name === 'shell' ? ['entry.js'] : ['entry.js', ...(preload.routes?.[name] ?? [])];
  const size = kb(closure(starts));
  const verdict = size > budget ? 'OVER' : 'ok';
  console.log(`check-first-load: ${name} ${size} KB (budget ${budget} KB) ${verdict}`);
  if (size > budget) over = true;
}
if (over) {
  console.error(
    'check-first-load: a first load is over its budget: something the first frame does not draw is imported statically. Find it with the' +
      " bundle's metafile and load it with `import lazy` (drawn in a `Deferred` with a skeleton), or move a name the root reads out of the file" +
      ' that holds a heavy view (a state class beside its sheet, an environment key beside its screen).',
  );
  process.exit(1);
}
