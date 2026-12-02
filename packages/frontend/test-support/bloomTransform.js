// `.bloom` modules (Bloom's own language) under Jest: compiled to TypeScript by the Bloom language
// compiler, then handed to Expo's normal transform, as Metro does for the app (`metro.config.js`),
// in the same migration mode: a `.bloom` module may import the TS modules not yet migrated.
const { createTransformer } = require('@oxy.so/bloom-language-compiler/jest');

module.exports = createTransformer({
  upstream: require('jest-expo/jest-preset').transform['\\.[jt]sx?$'],
  allowTsImports: true,
});
