import { describe, expect, it } from 'bun:test';
import {
  type ProfilePalettes,
  prerenderProfile,
  profileFrameCss,
  profilePreset,
  renderPrerenderProfile,
} from '../services/webshell/prerenderProfile';
import { deprioritizeAppBoot } from '../services/webshell/prerender';

/**
 * A profile's first frame is painted in its OWNER's colour, with their banner,
 * or not at all: a frame that changes colour at the handover is the flash it
 * exists to avoid.
 */

const palettes: ProfilePalettes = {
  'garnet-acid': {
    light: { '--background': 'rgb(255 233 235)', '--foreground': 'rgb(53 14 24)' },
    dark: { '--background': 'rgb(36 2 11)', '--foreground': 'rgb(255 233 235)' },
  },
  yellow: { light: { '--background': 'rgb(1 2 3)' }, dark: { '--background': 'rgb(3 2 1)' } },
};

const nate = {
  username: 'nate',
  name: { displayName: 'Nate' },
  color: 'garnet-acid',
  avatar: '01a1236a-7bb5-79ea-b83f-cb38c5e2944f',
  createdAt: '2026-02-03T10:08:23.997Z',
  links: ['https://nateisern.com/'],
  linksMetadata: [
    {
      url: 'https://nateisern.com/',
      faviconUrl: 'https://api.clarity.surf/favicons/nateisern.com',
    },
  ],
  ethosTotal: 0,
  _count: { followers: 12, following: 113 },
};
const design = {
  banner: 'https://cloud.oxy.so/banner?variant=w1280',
  posts: 101,
  reposts: 48,
  replies: 33,
};

describe('the profile first frame', () => {
  it("names the owner's preset the way the app resolves it", () => {
    expect(profilePreset('Garnet-Acid', palettes)).toBe('garnet-acid');
    expect(profilePreset('amber', palettes)).toBe('yellow');
    expect(profilePreset('#ff0088', palettes)).toBeNull();
    expect(profilePreset('nope', palettes)).toBeNull();
  });

  it('draws the profile header the app draws, in its colour', () => {
    const page = prerenderProfile(nate, design, palettes);
    expect(page?.preset).toBe('garnet-acid');
    const html = renderPrerenderProfile(page!, '/@nate');
    expect(html).toContain('data-palette="garnet-acid"');
    expect(html).toContain('<a href="/@nate">Nate</a>');
    expect(html).not.toContain('Verified');
    // The app's figures: each label over its value, followers first, the year joined last.
    expect(html).toContain(
      '<p class="mp-stats"><span class="mp-stat"><span>Followers</span><b>12</b></span><span class="mp-stat"><span>Following</span><b>113</b></span><span class="mp-stat"><span>Posts</span><b>101</b></span>',
    );
    expect(html).toContain(
      '<span class="mp-stat"><span>Ethos</span><b>0</b></span><span class="mp-stat"><span>Joined</span><b>2026</b></span>',
    );
    expect(html).toContain('href="https://nateisern.com/" rel="nofollow ugc noopener me"');
    // The cover at the 640 px rung, the avatar at the app's own.
    expect(html).toContain('src="https://cloud.oxy.so/banner?variant=w640"');
    expect(html).toMatch(
      /class="mp-pf-avatar" src="[^"]*01a1236a-7bb5-79ea-b83f-cb38c5e2944f[^"]*variant=thumb"/,
    );
  });

  it('draws one cover without a dark banner, as before', () => {
    const html = renderPrerenderProfile(prerenderProfile(nate, design, palettes)!, '/@nate');
    expect(html).toContain(
      '<div class="mp-cover"><img src="https://cloud.oxy.so/banner?variant=w640" alt="" fetchpriority="high" loading="eager" decoding="async"></div>',
    );
    expect(html).not.toContain('mp-cover-dark');
  });

  it('draws both covers when the profile has a dark banner, and shows the one its scheme picks', () => {
    const page = prerenderProfile(
      nate,
      { ...design, bannerDark: 'https://cloud.oxy.so/banner-dark?variant=w1280' },
      palettes,
    );
    expect(page?.bannerDark).toBe('https://cloud.oxy.so/banner-dark?variant=w640');
    const html = renderPrerenderProfile(page!, '/@nate');
    expect(html).toContain(
      '<img class="mp-cover-light" src="https://cloud.oxy.so/banner?variant=w640"',
    );
    expect(html).toContain(
      '<img class="mp-cover-dark" src="https://cloud.oxy.so/banner-dark?variant=w640"',
    );
    // Lazy, so the cover the scheme hides is never fetched.
    expect(html).not.toContain('loading="eager"');

    const css = profileFrameCss(palettes['garnet-acid']);
    expect(css).toContain('#mention-prerender .mp-cover-dark{display:none}');
    // The same two rules that choose the palette choose the cover: the OS unless the app forces light, or the app's dark.
    expect(css).toContain(
      '@media (prefers-color-scheme:dark){:root:not([data-bloom-theme-mode="light"]) #mention-prerender .mp-cover-light{display:none}:root:not([data-bloom-theme-mode="light"]) #mention-prerender .mp-cover-dark{display:block}}',
    );
    expect(css).toContain(
      ':root[data-bloom-theme-mode="dark"] #mention-prerender .mp-cover-light{display:none}',
    );
    // A profile with no preset has no palette, and still swaps its covers.
    expect(profileFrameCss(undefined)).toContain('.mp-cover-dark{display:block}');
  });

  it('draws a dark banner alone as the dark scheme cover only', () => {
    const html = renderPrerenderProfile(
      prerenderProfile(
        nate,
        { ...design, banner: undefined, bannerDark: 'https://cloud.oxy.so/d?variant=w1280' },
        palettes,
      )!,
      '/@nate',
    );
    expect(html).toContain('<img class="mp-cover-dark" src="https://cloud.oxy.so/d?variant=w640"');
    expect(html).not.toContain('mp-cover-light');
  });

  it('paints the preset in light, and in dark where the document is dark', () => {
    const css = profileFrameCss(palettes['garnet-acid']);
    expect(css).toContain(
      '#mention-prerender{--background:rgb(255 233 235);--foreground:rgb(53 14 24)}',
    );
    expect(css).toContain(
      ':root[data-bloom-theme-mode="dark"] #mention-prerender{--background:rgb(36 2 11);--foreground:rgb(255 233 235)}',
    );
    expect(css).toContain(
      '@media (prefers-color-scheme:dark){:root:not([data-bloom-theme-mode="light"])',
    );
  });

  it('draws no frame it could not colour the way the app does', () => {
    expect(prerenderProfile({ ...nate, color: '#ff0088' }, design, palettes)).toBeNull();
    expect(prerenderProfile(nate, design, undefined)).toBeNull();
    // No colour: the reader's own theme, as the app draws it.
    expect(
      prerenderProfile({ ...nate, color: undefined }, design, palettes)?.preset,
    ).toBeUndefined();
  });

  it('never lets a palette value escape its declaration', () => {
    const css = profileFrameCss({
      light: { '--background': 'red}body{display:none', '--ok': 'rgb(1 2 3)' },
      dark: {},
    });
    expect(css).not.toContain('body{display:none');
    expect(css).toContain('--ok:rgb(1 2 3)');
  });

  it("puts the cover ahead of the app's boot downloads", () => {
    const doc =
      '<link rel="preload" href="/x.woff2" as="font" data-first-paint-font><link rel="preload" href="/_expo/static/js/web/_layout-a.js" as="script" data-route-layout><script src="/_expo/static/js/web/entry-a.js" defer></script><script src="/oxy-sw-register.js" defer></script>';
    const out = deprioritizeAppBoot(doc);
    expect(out).toContain('<link fetchpriority="low" rel="preload" href="/x.woff2"');
    expect(out).toContain(
      '<script fetchpriority="low" src="/_expo/static/js/web/entry-a.js" defer>',
    );
    expect(out).toContain('<script src="/oxy-sw-register.js" defer>');
    expect(deprioritizeAppBoot(out)).toBe(out);
  });
});

describe("the profile first frame's posts", () => {
  it('draws the posts tab as the app does: the pinned post first under its label, as timeline rows', () => {
    const page = prerenderProfile(nate, design, palettes);
    const html = renderPrerenderProfile(page!, '/@nate', [
      {
        path: '/p/1',
        author: { name: 'Nate', handle: 'nate', profilePath: '/@nate' },
        text: 'pinned words',
        pinned: true,
      },
      {
        path: '/p/2',
        author: { name: 'Nate', handle: 'nate', profilePath: '/@nate' },
        text: 'latest words',
      },
    ]);
    expect(html).toContain(
      '<p class="mp-row-pin">Pinned</p><article class="mp-row mp-row-pinned">',
    );
    expect(html.indexOf('pinned words')).toBeLessThan(html.indexOf('latest words'));
    expect(html).not.toContain('Latest posts');
  });
});
