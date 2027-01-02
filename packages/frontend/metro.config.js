// The shared Oxy Metro config (`@oxy.so/app-preset/metro`): monorepo watch
// folder and block list (backend, docs, `.worktrees/`, `.claude/worktrees/`,
// caches and tests), symlink + package-exports resolution, the `.wasm` /
// `.woff2` / `.woff` asset extensions (Bloom imports its web fonts straight from
// JS), the release minifier, NativeWind, the Bloom single-instance rewrite and
// the complete `react-native` shim NativeWind needs on React Native 0.88
// (`AssetRegistry`; without it every `useFonts` fails and an Android release
// renders a blank window).
//
// The minifier settings are WEB ONLY. Metro skips the JS minifier whenever the
// transform profile is `hermes-stable`/`hermes-canary` (the `const minify =
// options.minify && …` guard in metro-transform-worker), and @expo/metro-config
// sets `hermes-stable` for every Hermes-enabled native build, so none of this
// reaches the Android/iOS bundle. Verified by exporting Android twice, with
// `drop_console` on and off: byte-identical bundles.
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { createOxyMetroConfig } = require('@oxy.so/app-preset/metro');

const config = createOxyMetroConfig(__dirname, {
  sharedTypesPackage: '@mention/shared-types',
  // NativeWind (v5) entry, imported by `app/_layout.tsx`. This is the preset's
  // default; it is named so the file the stylesheet comes from is visible here.
  cssInput: './global.css',
  // Strips `console.*` from the production web bundle (27 KB across the 105
  // chunks). Safe because the app's only console sink (`lib/logging`, on the
  // shared `@oxy.so/core/logger`) resolves to level `silent` outside
  // development anyway, and the minifier never runs on a development build.
  dropConsole: true,
});

// Web assets are UTF-8: preserve locale text instead of expanding every
// non-ASCII character into a six-byte Unicode escape (the preset defaults to
// `ascii_only: true`).
config.transformer.minifierConfig.output.ascii_only = false;

// Explicit local-only UI development: watch the owning library worktrees too.
// Production and ordinary development keep the published package resolver.
if (process.env.OXY_LOCAL_CHECKOUT_SOURCES === '1') {
  const origin = new URL(process.env.OXY_LOCAL_CHECKOUT_ORIGIN || '');
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.CI ||
    !process.argv.includes('start') ||
    !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  ) {
    throw new Error('Local checkout sources require interactive Expo start on loopback');
  }
  const { withLocalSources } = require('./scripts/local-sources.cjs');
  withLocalSources(config, __dirname, process.env);
}

// Expo awaits Metro's config before it serves or copies public/. This also
// covers direct expo start/export commands. Never import the engine into React.
async function prepareWebAssets() {
  const { copyAlloWorker } = await import('@oxy.so/allo-sdk/copy-worker');
  await copyAlloWorker(join(__dirname, 'public'));
  return config;
}

const [command = 'start', ...args] = process.argv.slice(2);
const serve = command === 'start' || command.startsWith('-');
const { platform } = parseArgs({
  args,
  options: { platform: { type: 'string', multiple: true, short: 'p' } },
  strict: false,
}).values;
const webExport =
  command === 'export' && (!platform || platform.includes('web') || platform.includes('all'));
module.exports = serve || webExport ? prepareWebAssets() : config;
