// emit.js <file.bloom> [--ts]: the module's emitted TS as the Jest transform compiles it in the harness.
const path = require('node:path'),
  fs = require('node:fs');
const FE = '/home/nate/Oxy/Mention/.worktrees/bloom-lang-postitem/packages/frontend';
const { compileBloomModule } = require(
  `${FE}/../../node_modules/@oxy.so/bloom-language-compiler/js/compile.js`,
);
const f = path.resolve(process.argv[2]);
const out = compileBloomModule(fs.readFileSync(f, 'utf8'), f, { root: FE, allowTsImports: true });
process.stdout.write(typeof out === 'string' ? out : (out.code ?? JSON.stringify(out, null, 1)));
