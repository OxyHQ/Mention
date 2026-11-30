// `.bloom` modules compiled for one platform (`#if os(…)`) or for a release build (`#if DEBUG`
// false), Swift's compile-time conditionals: the transform of the projects in
// jest.platforms.config.js; the harness's otherwise.
const { createTransformer } = require('@oxy.so/bloom-language-compiler/jest');

module.exports = {
  createTransformer: (config = {}) =>
    createTransformer({
      upstream: require('jest-expo/jest-preset').transform['\\.[jt]sx?$'],
      allowTsImports: true,
      platform: config.platform,
      debug: config.debug,
    }),
};
