import { StyleSheet, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { title } from '../__fixtures__/title';
import { FilmCard, FilmLogo } from '../FilmArt';

let mockRtl = false;
let renderer: TestRenderer.ReactTestRenderer;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es-MX' } }),
}));
jest.mock('@oxy.so/bloom/hooks', () => ({
  useIsRtl: () => mockRtl,
  usePrefersReducedMotion: () => false,
}));
jest.mock('@oxy.so/bloom/icons/OxyVideo', () => ({ OxyVideo: 'Icon' }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'Gradient' }));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('@/lib/navigation/router', () => ({ Link: 'Link' }));
jest.mock('@/components/common/VideoPlayer', () => 'Player');
jest.mock('@/components/videos/ResumeBar', () => ({ ResumeBar: 'Resume' }));

const render = (element: React.ReactElement) =>
  act(() => {
    renderer = TestRenderer.create(element);
  });
const all = (type: string) => renderer.root.findAll((node) => String(node.type) === type);
const link = () => renderer.root.findAllByProps({ accessibilityRole: 'link' })[0];
const texts = () => renderer.root.findAllByType(Text).map((node) => node.props.children);
const fail = (source: string) =>
  act(() => {
    const image = all('Image').find((node) => node.props.source === source);
    expect(image).toBeDefined();
    image?.props.onError();
  });
const logo = { url: 'title.png', thumbUrl: 'title-thumb.webp', width: 550, height: 145 };
const film = title('dreceres', {
  titleLogo: undefined,
  titleLogos: [
    {
      title: 'DRECERES',
      alt: 'Dreceres',
      source: 'official',
      language: 'ca',
      image: { url: 'original.png' },
    },
    { title: 'ATAJOS', alt: 'Atajos', source: 'adapted', language: 'es', image: logo },
  ],
  backdrop: { url: 'still.jpg', thumbUrl: 'thumb.webp', width: 1920 },
  trailer: { url: 'movie.mp4', hlsUrl: 'preview.m3u8' },
});

beforeEach(() => {
  jest.useFakeTimers();
  mockRtl = false;
});

afterEach(() => {
  act(() => renderer?.unmount());
  jest.useRealTimers();
});

it('shows the private progress on the poster without publishing a timestamp in its link', () => {
  render(<FilmCard film={film} position={31} duration={123} />);
  expect(all('Resume')[0].props).toMatchObject({ position: 31, duration: 123 });
  expect(all('Link')[0].props.href.params).toEqual({ id: film.id });
});

it('retries a broken thumbnail with the supplied original and keeps the localized title readable', () => {
  render(<FilmCard film={film} />);
  expect(all('Image').map((node) => node.props.source)).toEqual(['thumb.webp', 'title-thumb.webp']);
  expect(all('Image')[1].props).toMatchObject({
    accessibilityLabel: 'Atajos',
    contentFit: 'contain',
  });
  expect(link().props.accessibilityLabel).toMatch(/^Atajos,/);
  fail('thumb.webp');
  fail('title-thumb.webp');
  expect(all('Image').map((node) => node.props.source)).toEqual(['still.jpg', 'title.png']);
  fail('title.png');
  expect(texts()).toContain('Atajos');
  act(() => renderer.update(<FilmCard film={title('next')} />));
  expect(all('Image').map((node) => node.props.source)).toEqual(['next.jpg', 'next.png']);
  expect(texts()).not.toContain('Atajos');
});

it('uses the first download to size a newly published logo without remounting the image', () => {
  render(<FilmCard film={title('loop')} />);
  const mark = all('Image')[1];
  expect(mark.props.style.aspectRatio).toBe(4);
  act(() => mark.props.onLoad({ source: { width: 1152, height: 638 } }));
  expect(all('Image')[1]).toBe(mark);
  expect(mark.props.source).toBe('loop.png');
  expect(mark.props.style.aspectRatio).toBeCloseTo(1152 / 638);
  expect(mark.props.onLoad).toBeUndefined();
  expect(StyleSheet.flatten(all('Gradient')[0].props.style).alignItems).toBe('flex-start');
  act(() => renderer.update(<FilmCard film={title('other')} />));
  expect(all('Image')[1].props.style.aspectRatio).toBe(4);
});

it('only starts the permitted preview after focus settles and leaves the original still until then', () => {
  render(<FilmCard film={{ ...film, backdrop: { url: 'original.jpg' } }} />);
  act(() => link().props.onFocus());
  act(() => jest.advanceTimersByTime(349));
  expect(all('Player')).toHaveLength(0);
  act(() => jest.advanceTimersByTime(1));
  expect(all('Player')[0].props).toMatchObject({
    src: 'preview.m3u8',
    poster: 'original.jpg',
    gif: true,
  });
  act(() => link().props.onBlur());
  expect(all('Player')).toHaveLength(0);
  expect(all('Image')[0].props.source).toBe('original.jpg');
});

it('shows a title without images and falls back to a text heading if a hero file fails', () => {
  render(<FilmCard film={title('missing', { backdrop: undefined, titleLogo: { url: '' } })} />);
  expect(all('Image')).toHaveLength(0);
  expect(texts()).toContain('missing');
  act(() =>
    renderer.update(<FilmLogo logo={{ image: logo, alt: 'Atajos' }} scale={1} surface="hero" />),
  );
  expect(all('Image')[0].props.priority).toBe('high');
  fail('title.png');
  expect(texts()).toEqual(['Atajos']);
});

it('keeps the logo separate from the picture zoom and mirrors the side shade with reading direction', () => {
  const side = title('wing-it', { logoInk: 'dark' });
  render(<FilmCard film={side} />);
  const gradient = () => all('Gradient')[0].props;
  expect(gradient().end.x).toBe(0);
  expect(gradient().colors.at(-1)).toBe('rgba(255,255,255,0.85)');
  expect(StyleSheet.flatten(all('Image')[0].props.style).transform).toEqual([{ scale: 1.06 }]);
  expect(StyleSheet.flatten(all('Image')[1].props.style).transform).toBeUndefined();
  mockRtl = true;
  act(() => renderer.update(<FilmCard film={{ ...side }} />));
  expect(gradient().end.x).toBe(1);
  act(() => renderer.update(<FilmCard film={title('singularity')} portrait />));
  expect(gradient().end.y).toBe(0);
});

it('never crops or previews protected art, even if noDerivatives is missing from an older card', () => {
  const permissions = { ...film.permissions, allowsDerivatives: false };
  render(<FilmCard film={{ ...film, permissions, poster: { url: 'poster-crop.jpg' } }} portrait />);
  expect(link().props.onFocus).toBeUndefined();
  act(() => jest.advanceTimersByTime(500));
  expect(all('Player')).toHaveLength(0);
  expect(all('Gradient')).toHaveLength(0);
  expect(all('Image')).toHaveLength(1);
  expect(all('Image')[0].props).toMatchObject({ source: 'thumb.webp', contentFit: 'contain' });
  expect(texts()).toContain('dreceres');
  act(() => renderer.update(<FilmCard film={{ ...film, sensitiveContent: true }} />));
  expect(link().props.onFocus).toBeUndefined();
  act(() => jest.advanceTimersByTime(500));
  expect(all('Image')).toHaveLength(0);
  expect(all('Player')).toHaveLength(0);
  expect(texts()).toContain('watch.films.graphicContent');
});
