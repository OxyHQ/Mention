// lang-mention-25 (main's ruling a): suites that drive a module's other platform branches run
// in a project of that platform, where a `.bloom` module's `#if os(…)` is compiled for it, as the
// app compiles it; a suite that drives a release build's branch (`__DEV__` false) runs in a
// release project, where `#if DEBUG` is false (lang-mention-26). The default project
// (package.json, iOS, a development build) runs everything else.
const path = require('path');
const base = require('../package.json').jest;
const root = path.resolve(__dirname, '..');
const at = (name, tests, { platform, debug = true } = {}) => ({
  ...base,
  rootDir: root,
  displayName: name,
  globals: { ...(base.globals ?? {}), BLOOM_TEST_PLATFORM: platform ?? 'ios', BLOOM_TEST_DEBUG: debug },
  transform: {
    ...base.transform,
    '\\.bloom$': ['<rootDir>/test-support/bloomTransform.platform.js', { platform, debug }],
  },
  testMatch: tests.map((t) => `<rootDir>/${t}`),
});
module.exports = {
  projects: [
    at('android', ['components/Post/__tests__/PostArticleModal.test.tsx'], { platform: 'android' }),
    at('web', ['components/Profile/__tests__/ProfileShell.web.test.tsx'], { platform: 'web' }),
    at('release', ['__tests__/checkoutPlaygroundBoundary.test.tsx'], { debug: false }),
  ],
};
