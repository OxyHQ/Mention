import fs from 'node:fs';
import path from 'node:path';

/** Installed package, not just our patch text: bun must actually apply the fix. */
it('uses the navigation theme for the native stack and honors hidden headers', () => {
  const packageRoot = path.dirname(require.resolve('expo-router/package.json'));
  const implementation = fs.readFileSync(
    path.join(packageRoot, 'build/layouts/experimental-stack/ExperimentalStackView.js'),
    'utf8',
  );
  expect(implementation.match(/backgroundColor: colors\.background/g)).toHaveLength(2);
  expect(implementation).toContain('options.headerShown === false ? null');
});
