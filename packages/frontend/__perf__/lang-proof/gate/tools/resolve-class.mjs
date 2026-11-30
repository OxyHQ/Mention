// DEV ONLY (lang-mention-render-2): resolve-class.mjs <frontend dir> <class list>. The RN style
// NativeWind gives a className, made as the app makes it: Tailwind 4 over the app's global.css for
// those classes, then react-native-css's compiler (the one Metro runs). Prints
// { "<class>": style | null } as JSON: null for a class whose rule is conditional (a media query,
// a pseudo-class, a variable), which a static style cannot stand for.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
const [fe, classList] = process.argv.slice(2);
const require = createRequire(path.join(fe, 'package.json'));
const tw = await import(require.resolve('@tailwindcss/node'));
const rnc = require('react-native-css/compiler');
const compiler = await tw.compile(readFileSync(path.join(fe, 'global.css'), 'utf8'), { base: fe, onDependency: () => {} });
const classes = classList.split(/\s+/).filter(Boolean);
const rules = Object.fromEntries(rnc.compile(compiler.build(classes)).stylesheet().s ?? []);
const plain = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const out = {};
for (const name of classes) {
  const ruleSet = rules[name];
  if (!ruleSet) { out[name] = {}; continue; }
  let style = {};
  for (const rule of ruleSet) {
    const conditional = Object.keys(rule).some((k) => !['s', 'd'].includes(k));
    const decls = rule.d ?? [];
    if (conditional || !decls.every((d) => d && typeof d === 'object' && !Array.isArray(d) && Object.values(d).every(plain))) { style = null; break; }
    for (const d of decls) style = { ...style, ...d };
  }
  out[name] = style;
}
console.log(JSON.stringify(out));
