/** The active web domain, public aliases and independent federation identity. */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  FEDERATION_DOMAIN,
  FEDERATION_HANDLE_DOMAIN,
  PUBLIC_INSTANCE_WEB_HOSTS,
  WEB_ALIAS_HOSTS,
  WEB_BASE_URL,
  parseWebAliasHosts,
} from '@/config';
import { localFederatedHandle } from '@/utils/localFederatedHandle';
import { OWN_PROFILE_HOSTS, ownProfileHostsFor } from '@/utils/ownProfileLinks';
import { postPermalink } from '@/utils/postPermalink';
import { webUrl } from '@/utils/webUrl';

describe('public instance defaults', () => {
  it('serves links and handles on the active identity', () => {
    expect(WEB_BASE_URL).toBe('https://mention.org');
    expect(FEDERATION_DOMAIN).toBe('mention.org');
    expect(FEDERATION_HANDLE_DOMAIN).toBe('mention.org');
    expect(webUrl('')).toBe('https://mention.org');
    expect(postPermalink('abc123')).toBe('https://mention.org/p/abc123');
    expect(webUrl('/@alice')).toBe('https://mention.org/@alice');
    expect(webUrl('/@news')).toBe('https://mention.org/@news');
    expect(webUrl('/live-rooms/r1')).toBe('https://mention.org/live-rooms/r1');
    expect(webUrl('/lists/l1')).toBe('https://mention.org/lists/l1');
    expect(webUrl('/help/community-notes')).toBe('https://mention.org/help/community-notes');
    expect(localFederatedHandle('alice')).toBe('@alice@mention.org');
  });

  it('recognises mention.earth and mention.org links as its own', () => {
    expect(WEB_ALIAS_HOSTS).toEqual(['mention.earth', 'mention.org']);
    expect(OWN_PROFILE_HOSTS).toEqual(['mention.org', 'mention.earth']);
  });
});

describe('the share-link builders read WEB_BASE_URL, not a literal host', () => {
  // A comment may still name the host; code that builds a link may not.
  const files = [
    'utils/postPermalink.ts',
    'components/Profile/hooks/usePersonProfileView.tsx',
    'utils/gallerySharePermalink.ts',
    'app/(app)/live-rooms/[id].tsx',
    'app/(app)/lists/[id].tsx',
    'components/WhoToFollowTab.tsx',
    'components/Profile/ConnectionsScreen.tsx',
    'components/CommunityNotes/useCommunityNoteSheets.tsx',
    'components/settings/pages/fediverse/index.tsx',
  ];
  it.each(files)('%s', (file) => {
    const source = readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toMatch(/mention\.(earth|org)/);
    expect(code).not.toMatch(/new URL\(WEB_BASE_URL\)\.host/);
  });
});

describe('web alias hosts (EXPO_PUBLIC_WEB_ALIAS_HOSTS)', () => {
  it('defaults to the public instance hosts on either of them', () => {
    expect(parseWebAliasHosts(undefined, 'https://mention.earth')).toEqual([
      ...PUBLIC_INSTANCE_WEB_HOSTS,
    ]);
    expect(parseWebAliasHosts('', 'https://mention.org/')).toEqual([...PUBLIC_INSTANCE_WEB_HOSTS]);
  });

  it('defaults to none on any other deployment, so it never claims our links', () => {
    expect(parseWebAliasHosts(undefined, 'https://social.alpha.example')).toEqual([]);
    expect(parseWebAliasHosts(undefined, 'not a url')).toEqual([]);
  });

  it('honours an explicit list and none', () => {
    expect(parseWebAliasHosts(' a.example, https://B.example/ ,,a.example', 'https://x')).toEqual([
      'a.example',
      'b.example',
    ]);
    expect(parseWebAliasHosts('none', 'https://mention.earth')).toEqual([]);
    expect(parseWebAliasHosts('NONE', 'https://mention.org')).toEqual([]);
  });

  it('own profile hosts are the web host plus the aliases, once each', () => {
    expect(ownProfileHostsFor('https://mention.org', ['mention.earth', 'mention.org'])).toEqual([
      'mention.org',
      'mention.earth',
    ]);
    expect(ownProfileHostsFor('https://social.alpha.example', [])).toEqual([
      'social.alpha.example',
    ]);
    expect(ownProfileHostsFor('not a url', ['mention.org'])).toEqual([]);
  });
});

describe('independent host overrides', () => {
  afterEach(() => {
    jest.dontMock('@/config');
  });

  it('preserves the handle identity when a deployment uses another web host', () => {
    jest.isolateModules(() => {
      jest.doMock('@/config', () => ({
        ...jest.requireActual('@/config'),
        WEB_BASE_URL: 'https://example.org',
      }));
      const { postPermalink } = require('@/utils/postPermalink');
      const { webUrl } = require('@/utils/webUrl');
      const { localFederatedHandle } = require('@/utils/localFederatedHandle');
      expect(postPermalink('abc123')).toBe('https://example.org/p/abc123');
      expect(webUrl('/@alice')).toBe('https://example.org/@alice');
      expect(localFederatedHandle('alice')).toBe('@alice@mention.org');
    });
  });

  it('leaves links and actor identities intact when a deployment moves its handles', () => {
    jest.isolateModules(() => {
      jest.doMock('@/config', () => ({
        ...jest.requireActual('@/config'),
        FEDERATION_HANDLE_DOMAIN: 'example.org',
      }));
      const { localFederatedHandle } = require('@/utils/localFederatedHandle');
      const { webUrl } = require('@/utils/webUrl');
      const config = require('@/config');
      expect(localFederatedHandle('alice')).toBe('@alice@example.org');
      expect(webUrl('/@alice')).toBe('https://mention.org/@alice');
      expect(config.FEDERATION_DOMAIN).toBe('mention.org');
    });
  });
});
