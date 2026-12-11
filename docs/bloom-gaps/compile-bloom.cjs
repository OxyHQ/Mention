const { readFileSync } = require('fs');
const { join, resolve } = require('path');
const FRONTEND = process.cwd();
const { createTransformer } = require('@oxy.so/bloom-language-compiler/jest');
const transformer = createTransformer({
  upstream: require('jest-expo/jest-preset').transform['\\.[jt]sx?$'],
  allowTsImports: true,
  platform: process.argv[3] || 'ios',
});
const path = join(FRONTEND, process.argv[2]);
const out = transformer.process(readFileSync(path, 'utf8'), path, {
  config: {
    rootDir: FRONTEND,
    haste: { defaultPlatform: process.argv[3] || 'ios' },
    transform: [],
    globals: {},
  },
  cacheFS: new Map(),
  transformerConfig: {},
  supportsStaticESM: false,
  supportsDynamicImport: false,
  supportsExportNamespaceFrom: false,
  supportsTopLevelAwait: false,
  instrument: false,
  configString: '{}',
});
const code = typeof out === 'string' ? out : out.code;
console.log(code.replace(/\n\/\/# sourceMappingURL=.*/, ''));
