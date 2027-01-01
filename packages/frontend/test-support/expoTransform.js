// Use Expo’s transforms in Jest. Resolve lazy chunks as asynchronous CommonJS
// modules here, including the default exports of JSON translation catalogs.
const [babelJest, options] = require('jest-expo/jest-preset').transform['\\.[jt]sx?$'];
const [expo, ...presets] = options.presets;

module.exports.createTransformer = ({ supportsReactCompiler = false } = {}) =>
  require(babelJest).createTransformer({
    ...options,
    caller: { ...options.caller, supportsReactCompiler },
    // Jest instruments unvisited files as ESM unless the preset opts into
    // CommonJS. They must be measured with the same transform as mounted routes.
    presets: [[expo, { disableImportExportTransform: false }], ...presets],
    plugins: [require.resolve('@babel/plugin-transform-dynamic-import')],
  });
