/** @jest-environment jsdom */
import TestRenderer, { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import { usePwaHead } from '../usePwaHead';

jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('@/config', () => ({
  INSTANCE_NAME: 'Managed Mention',
  INSTANCE_ACCENT_COLOR: '#123456',
}));

function Probe() {
  usePwaHead();
  return null;
}

function mount() {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(<Probe />);
  });
  act(() => tree?.unmount());
}

beforeEach(() => {
  document.head.innerHTML = '';
  Platform.OS = 'web';
});

test('injects the manifest link and the PWA metas once, however often it mounts', () => {
  mount();
  mount();
  const manifests = document.head.querySelectorAll('link[rel="manifest"]');
  expect(manifests).toHaveLength(1);
  expect(manifests[0]?.getAttribute('href')).toBe('/manifest.json');
  expect(
    document.head.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content'),
  ).toBe('Managed Mention');
  expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
    '#123456',
  );
  expect(document.head.querySelectorAll('meta[name="apple-mobile-web-app-capable"]')).toHaveLength(
    1,
  );
});

test('keeps a manifest or meta the page already has', () => {
  document.head.innerHTML =
    '<link rel="manifest" href="/custom.json"><meta name="theme-color" content="#000000">';
  mount();
  expect(document.head.querySelector('link[rel="manifest"]')?.getAttribute('href')).toBe(
    '/custom.json',
  );
  expect(document.head.querySelectorAll('meta[name="theme-color"]')).toHaveLength(1);
});

test('leaves the document alone on native', () => {
  Platform.OS = 'ios';
  mount();
  expect(document.head.children).toHaveLength(0);
});
