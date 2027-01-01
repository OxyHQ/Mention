import { BloomThemeProvider, useThemePaint } from '@oxy.so/bloom/theme';
import { useTheme } from 'expo-router';
import TestRenderer, { act } from 'react-test-renderer';
import { NativeThemeBridge } from '../NativeThemeBridge';

it('updates the native navigator with the active Bloom palette', () => {
  const paint = jest.fn();
  function Scene() {
    const native = useTheme();
    const bloom = useThemePaint();
    paint(native.dark, native.colors.background === bloom.background);
    return null;
  }
  const app = (mode: 'light' | 'dark') => (
    <BloomThemeProvider mode={mode} fonts={false}>
      <NativeThemeBridge>
        <Scene />
      </NativeThemeBridge>
    </BloomThemeProvider>
  );
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(app('light'));
  });
  expect(paint).toHaveBeenLastCalledWith(false, true);
  act(() => tree.update(app('dark')));
  expect(paint).toHaveBeenLastCalledWith(true, true);
  act(() => tree.unmount());
});
