import type { ReactElement } from 'react';
import { Text, View } from 'react-native';
import { openExternalLink } from '@/utils/openExternalLink';
import TestRenderer, { act } from 'react-test-renderer';
import type { CatalogFilmDetail } from '@mention/shared-types/film';
import { OxyArrowLeftS } from '@oxy.so/bloom/icons/OxyArrowLeftS';
import { OxyArrowRightS } from '@oxy.so/bloom/icons/OxyArrowRightS';
import { title } from '../__fixtures__/title';
import { WatchSpotlight } from '../WatchSpotlight';
import WatchFilm from '../WatchFilm';

const mockPush = jest.fn();
const mockQuery = jest.fn();
const mockCleared = jest.fn();
const mockShare = jest.fn();
let mockFocused = true;
let mockReduced = false;
let mockRtl = false;
let mockScreenHeight = 812;
let mockPanelWidth = 1024;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { credit?: string }) => (args?.credit ? `${key} ${args.credit}` : key),
    i18n: { language: 'ca' },
  }),
}));
jest.mock('@/stores/trendsStore', () => ({
  useTrendsStore: (select: (state: { readerLanguages: string[] }) => unknown) =>
    select({ readerLanguages: ['fr', 'es-ES'] }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => mockQuery(),
  useQueryClient: () => ({ getQueryData: mockCleared }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ isAuthResolved: true, canUsePrivateApi: true, user: { id: 'reader' } }),
}));
jest.mock('@oxy.so/bloom/hooks', () => ({
  useContainerWidth: () => ({ width: mockPanelWidth, onLayout: jest.fn() }),
  useIsRtl: () => mockRtl,
  usePrefersReducedMotion: () => mockReduced,
}));
jest.mock('@oxy.so/bloom/carousel', () => ({
  Carousel: 'Carousel',
  CarouselItem: 'CarouselItem',
  CarouselDots: 'Dots',
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/dialog', () => ({ Dialog: 'Dialog' }));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenInsets: () => ({ top: 0, bottom: 150 }) }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  default: () => ({ width: 812, height: mockScreenHeight, fontScale: 1, scale: 1 }),
}));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'Gradient' }));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('@/lib/navigation/router', () => ({
  useIsFocused: () => mockFocused,
  useRouter: () => ({ push: mockPush }),
  Redirect: 'Redirect',
}));
jest.mock('@/utils/shareLink', () => ({ shareLink: (input: unknown) => mockShare(input) }));
jest.mock('@/utils/webUrl', () => ({ webUrl: (path: string) => `https://mention.org${path}` }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ WatchVideoSkeleton: 'Skeleton' }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoFullscreen: 'VideoFullscreen' }));
jest.mock('@/components/videos/WatchPlaybackVideo', () => ({ WatchPlaybackVideo: 'Player' }));
jest.mock('@/components/videos/WatchCaptionsToggle', () => ({ WatchCaptionsToggle: 'Captions' }));
jest.mock('../FilmArt', () => ({ FilmArt: 'FilmArt', FilmCard: 'FilmCard', FilmLogo: 'FilmLogo' }));
jest.mock('../watchData', () => ({ useWatchCatalog: () => ({}), readFilm: jest.fn() }));
jest.mock('../WatchShelf', () => ({ WatchShelf: 'Shelf' }));

const film: CatalogFilmDetail = {
  ...title('123'),
  sourceUrl: 'https://media.example.test/123',
  rightsHolder: 'Studio',
  attribution: 'Title by Studio',
  license: { name: 'CC BY', url: 'https://media.example.test/license' },
  subtitles: [],
  synopses: [],
  video: { url: 'original.mp4', hlsUrl: 'published.m3u8' },
};

let renderer: TestRenderer.ReactTestRenderer;
const render = (element: ReactElement) =>
  act(() => {
    renderer = TestRenderer.create(element);
  });
const all = (type: string) => renderer.root.findAll((node) => String(node.type) === type);
const press = (label: string) =>
  act(() => {
    const control = all('Button').find(
      ({ props }) => (props.accessibilityLabel || props.children) === label,
    );
    expect(control).toBeDefined();
    control?.props.onPress();
  });
const advance = () => act(() => jest.advanceTimersByTime(7000));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockQuery.mockReturnValue({ data: { kind: 'film', film } });
  mockCleared.mockReturnValue(undefined);
  mockFocused = true;
  mockReduced = false;
  mockRtl = false;
  mockScreenHeight = 812;
  mockPanelWidth = 1024;
});

afterEach(() => {
  act(() => renderer?.unmount());
  jest.useRealTimers();
});

it('pauses rotation in the info dialog and shares and plays the selected film by canonical ID', () => {
  render(<WatchSpotlight titles={[film, title('456')]} width={390} />);
  const index = () => all('Carousel')[0].props.index;
  expect(index()).toBe(0);
  advance();
  expect(index()).toBe(1);
  press('watch.films.moreInfo');
  advance();
  expect(index()).toBe(1);
  expect(all('Dialog')[0].props.title).toBe('456');
  act(() => all('Dialog')[0].props.onClose());
  press('videos.pause');
  advance();
  expect(index()).toBe(1);
  press('videos.next');
  expect(index()).toBe(0);
  press('videos.previous');
  press('videos.share');
  expect(mockShare).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'https://mention.org/watch/456' }),
  );
  press('watch.films.play');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/watch/[id]', params: { id: '456' } });
});

it('stops rotation offscreen and with reduced motion, but keeps manual navigation', () => {
  mockFocused = false;
  const hero = () => <WatchSpotlight titles={[film, title('456')]} width={320} />;
  render(hero());
  advance();
  expect(all('Carousel')[0].props.index).toBe(0);
  mockReduced = true;
  mockFocused = true;
  act(() => renderer.update(hero()));
  advance();
  expect(all('Carousel')[0].props.index).toBe(0);
  press('videos.previous');
  expect(all('Carousel')[0].props.index).toBe(1);
});

it('mirrors the reading shade and arrows without reversing the title order', () => {
  const hero = () => <WatchSpotlight titles={[film, title('456'), title('789')]} width={1030} />;
  const arrow = (label: string) =>
    all('Button').find(({ props }) => props.accessibilityLabel === label)?.props.leadingIcon;
  render(hero());
  expect(arrow('videos.previous')).toBe(OxyArrowLeftS);
  expect(arrow('videos.next')).toBe(OxyArrowRightS);
  expect(all('Gradient')[0].props.start.x).toBe(0);
  mockRtl = true;
  act(() => renderer.update(hero()));
  expect(arrow('videos.previous')).toBe(OxyArrowRightS);
  expect(arrow('videos.next')).toBe(OxyArrowLeftS);
  expect(all('Gradient')[0].props.start.x).toBe(1);
  expect(all('Gradient')[0].props.end.x).toBeCloseTo(0.24);
  press('videos.next');
  expect(all('Carousel')[0].props.index).toBe(1);
  press('videos.previous');
  expect(all('Carousel')[0].props.index).toBe(0);
});

it('shows the film preview without creating a decoder and gives a timestamp playback precedence', () => {
  render(<WatchFilm id={film.id} supervised={false} details actions={<View testID="actions" />} />);
  expect(renderer.root.findAllByProps({ testID: 'actions' })).toHaveLength(0);
  expect(all('Player')).toHaveLength(0);
  expect(all('FilmArt')).toHaveLength(1);
  press('watch.films.about');
  expect(all('Dialog')).toHaveLength(1);
  act(() => all('Dialog')[0].props.onClose());
  act(() =>
    renderer.update(
      <WatchFilm
        id={film.id}
        supervised={false}
        details
        actions={<View testID="actions" />}
        startAt={42}
        resumePosition={10}
      />,
    ),
  );
  expect(all('Player')[0].props.video).toMatchObject({ source: 'published.m3u8', startAt: 42 });
  expect(renderer.root.findAllByProps({ testID: 'actions' }).length).toBeGreaterThan(0);
});

it('keeps one localized detail heading and preserves the actions across panel widths', () => {
  const preview = () => <WatchFilm id={film.id} supervised={false} details />;
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, titleLogoAlt: 'Atajos' } } });
  render(preview());
  for (const width of [1024, 390, 620]) {
    mockPanelWidth = width;
    act(() => renderer.update(preview()));
    expect(all('FilmLogo')).toHaveLength(1);
    expect(all('FilmLogo')[0].props).toMatchObject({
      surface: 'landscape',
      scale: 1.5,
      logo: { alt: 'Atajos' },
    });
    expect(all('FilmArt')[0].props.logo).toBeUndefined();
    expect(all('Player')).toHaveLength(0);
    expect(all('Button').filter((node) => node.props.children === 'watch.films.play')).toHaveLength(
      1,
    );
  }
  press('watch.films.play');
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/watch/[id]', params: { id: film.id } });
});

it.each([
  ['from the post', undefined, false, 'resume'],
  ['removed', null, false, 'play'],
  ['cleared before opening the film', undefined, true, 'play'],
  ['watched again', { position: 20, mediaIndex: 0 }, true, 'resume'],
] as const)(
  'labels a film %s without resurrecting a deleted position',
  (_mode, spot, cleared, label) => {
    mockCleared.mockReturnValue(cleared);
    mockQuery
      .mockReturnValueOnce({ data: { kind: 'film', film } })
      .mockReturnValueOnce({ data: spot });
    render(<WatchFilm id={film.id} supervised={false} details resumePosition={15} />);
    press(`watch.films.${label}`);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/watch/[id]', params: { id: film.id } });
  },
);

it('keeps dark logos off the shaded heading and protected images free of overlays', () => {
  const preview = () => <WatchFilm id={film.id} supervised={false} details />;
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, logoInk: 'dark' } } });
  render(preview());
  expect(all('Gradient')).toHaveLength(2);
  expect(all('FilmLogo')).toHaveLength(0);
  expect(
    renderer.root.findAllByProps({ accessibilityLabel: film.title, accessibilityRole: 'header' })
      .length,
  ).toBeGreaterThan(0);
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, noDerivatives: true } } });
  act(() => renderer.update(preview()));
  expect(all('FilmArt')).toHaveLength(1);
  expect(all('Gradient')).toHaveLength(0);
  expect(all('FilmLogo')).toHaveLength(0);
});

it('respects the screen footer when rotating, keeping the same inline player', () => {
  const picture = () => <WatchFilm id={film.id} supervised={false} details={false} />;
  render(picture());
  const player = all('Player')[0];
  const maximum = () =>
    renderer.root.findAllByProps({ testID: 'watch-player-inline' })[0].props.style.maxHeight;
  expect(maximum()).toBe(662);
  mockScreenHeight = 375;
  act(() => renderer.update(picture()));
  expect(maximum()).toBe(225);
  expect(all('Player')[0]).toBe(player);
});

it('puts the controls under the player before the synopsis, however long that is', () => {
  const synopsis = 'A long synopsis';
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, synopsis } } });
  render(<WatchFilm id={film.id} supervised={false} details={false} />);
  const order = renderer.root
    .findAll(({ type, props }) => String(type) === 'Captions' || props.children === synopsis)
    .map(({ type }) => String(type) === 'Captions');
  expect(order.indexOf(true)).toBe(0);
  expect(order).toContain(false);
});

it('offers the film’s own subtitle tracks and intro range to the active decoder', () => {
  const subtitles = [{ language: 'es', label: 'Español', url: '/watch/123/subtitles/es.vtt' }];
  mockQuery.mockReturnValue({
    data: { kind: 'film', film: { ...film, subtitles, intro: { startSec: 15, endSec: 43 } } },
  });
  render(<WatchFilm id={film.id} supervised={false} details={false} />);
  expect(all('Player')[0].props.video.media).toMatchObject({
    captions: subtitles,
    skipRanges: [{ start: 15, end: 43, label: 'watch.films.skipIntro' }],
  });
});

it('passes the reader language order and the film audio metadata to playback', () => {
  const audioTracks = [
    { label: 'English', language: 'en', kind: 'original' },
    { label: 'Español', language: 'es-419', kind: 'dub' },
  ];
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, audioTracks } } });
  render(<WatchFilm id={film.id} supervised={false} details={false} />);
  expect(all('Player')[0].props.video.media.filmAudio).toEqual({
    languages: ['fr', 'es-ES'],
    tracks: audioTracks,
  });
});

it('requires an affirmative action before mounting sensitive playback or showing artwork', () => {
  mockQuery.mockReturnValue({ data: { kind: 'film', film: { ...film, sensitiveContent: true } } });
  render(<WatchFilm id={film.id} supervised={false} details />);
  expect(all('Player')).toHaveLength(0);
  expect(all('FilmArt')).toHaveLength(0);
  expect(all('SEO')[0].props.image).toBeUndefined();
  press('watch.films.play');
  expect(all('Player')[0].props.video.source).toBe('published.m3u8');
});

it('redirects legacy titles to a canonical ID, preserving the intent of older links', () => {
  render(<WatchFilm id="old-title" supervised={false} details />);
  expect(all('Redirect')[0].props.href.params).toEqual({ id: film.id, mode: 'details' });
  expect(all('Player')).toHaveLength(0);
});

it.each(['blocked', 'missing'])('keeps %s titles out of the player and search index', (kind) => {
  mockQuery.mockReturnValue({ data: { kind } });
  render(<WatchFilm id={film.id} supervised={false} details={false} />);
  expect(all('SEO')[0].props).toMatchObject({
    robots: 'noindex,nofollow',
    title: `watch.films.${kind}`,
  });
  expect(all('Player')).toHaveLength(0);
});

const logoCredit = {
  credit: 'Design Studio',
  license: { name: 'Logo licence', url: 'https://media.example.test/logo' },
};

it.each([true, false])(
  'keeps the separate title credit below the film and links both licences (details=%s)',
  (details) => {
    mockQuery.mockReturnValue({
      data: { kind: 'film', film: { ...film, titleLogoCredit: logoCredit } },
    });
    render(<WatchFilm id={film.id} supervised={false} details={details} />);
    const copy = renderer.root.findAllByType(Text).map((node) => node.props.children);
    const credit = 'watch.films.titleLogoCredit Design Studio';
    expect(copy).toContain(film.rightsHolder);
    expect(copy.indexOf(credit)).toBeGreaterThan(copy.indexOf(film.rightsHolder));
    const links = () =>
      renderer.root.findAllByType(Text).filter((node) => node.props.accessibilityRole === 'link');
    expect(links().map((node) => node.props.children)).toEqual([
      film.license.name,
      logoCredit.license.name,
    ]);
    for (const link of links())
      act(() => {
        link.props.onPress();
      });
    expect(openExternalLink).toHaveBeenNthCalledWith(1, film.license.url);
    expect(openExternalLink).toHaveBeenNthCalledWith(2, logoCredit.license.url);
    press('watch.films.about');
    expect(
      all('Dialog')[0]
        .findAllByType(Text)
        .some((node) => node.props.children === credit),
    ).toBe(true);
  },
);

it('credits the displayed fallback logo and drops the credit on a film without one', () => {
  const titles = ['en', 'ca'].map((language) => ({
    language,
    image: { url: `${language}.png` },
    title: language,
    source: 'official',
    alt: language,
    credit: { ...logoCredit, credit: language },
  }));
  mockQuery.mockReturnValue({
    data: { kind: 'film', film: { ...film, titleLogo: undefined, titleLogos: titles } },
  });
  const view = () => <WatchFilm id={film.id} supervised={false} details />;
  render(view());
  const credits = () =>
    renderer.root
      .findAllByType(Text)
      .map((node) => node.props.children)
      .filter((value) => String(value).startsWith('watch.films.titleLogoCredit'));
  expect(credits()).toEqual(['watch.films.titleLogoCredit ca']);
  mockQuery.mockReturnValue({ data: { kind: 'film', film } });
  act(() => renderer.update(view()));
  expect(credits()).toEqual([]);
});
