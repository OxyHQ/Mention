/**
 * Bloom's fonts under Jest. `BloomThemeProvider`, which every rendered `.bloom` view needs, loads
 * Bloom's faces through `expo-font`'s `useFonts`, even with `fonts={false}`. In Jest that load
 * rejects after a test has finished, and the late `console.error` fails an in-band run ("Cannot
 * log after tests are done") with every test passing. Unit tests do not test font loading: the
 * fonts report loaded (as `PostContentTextTruncatedLink.test.tsx` already had them). A suite's own
 * `jest.mock('expo-font')` still takes precedence.
 */
jest.mock('expo-font', () => ({
  ...jest.requireActual('expo-font'),
  useFonts: () => [true, null],
}));
