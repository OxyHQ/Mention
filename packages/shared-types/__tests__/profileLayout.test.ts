import { describe, expect, it } from 'bun:test';
import {
  PROFILE_LAYOUTS,
  defaultProfileLayout,
  isProfileLayout,
  resolveProfileLayout,
} from '../src/profileUrls';
import { schemaOrgProfileType } from '../src/seo';

describe('profile layout — how a profile page at /@<handle> is drawn', () => {
  it('knows exactly the two layouts', () => {
    expect([...PROFILE_LAYOUTS]).toEqual(['standard', 'publication']);
    expect(isProfileLayout('standard')).toBe(true);
    expect(isProfileLayout('publication')).toBe(true);
    for (const value of ['channel', 'Publication', '', null, undefined, 1, {}]) {
      expect(isProfileLayout(value)).toBe(false);
    }
  });

  it('defaults a former Mention channel (a local channel account) to a publication', () => {
    expect(defaultProfileLayout({ kind: 'channel' })).toBe('publication');
    expect(resolveProfileLayout({ kind: 'channel' })).toBe('publication');
    expect(resolveProfileLayout({ kind: 'channel' }, null)).toBe('publication');
    // Its owner may still choose the standard page.
    expect(resolveProfileLayout({ kind: 'channel' }, 'standard')).toBe('standard');
    // A remote channel (a PeerTube channel) is a remote profile.
    expect(defaultProfileLayout({ kind: 'channel', isFederated: true })).toBe('standard');
  });

  it('defaults every other account to standard, an organization included', () => {
    for (const kind of [
      'personal',
      'organization',
      'project',
      'bot',
      'community',
      null,
      undefined,
    ] as const) {
      expect(defaultProfileLayout({ kind })).toBe('standard');
    }
    expect(defaultProfileLayout(null)).toBe('standard');
    expect(defaultProfileLayout(undefined)).toBe('standard');
  });

  it('keeps a remote account standard, even a remote organization or channel', () => {
    expect(defaultProfileLayout({ kind: 'organization', isFederated: true })).toBe('standard');
    expect(defaultProfileLayout({ kind: 'channel', isFederated: true })).toBe('standard');
  });

  it("resolves to the owner's stored choice when it is a layout", () => {
    expect(resolveProfileLayout({ kind: 'personal' }, 'publication')).toBe('publication');
    expect(resolveProfileLayout({ kind: 'organization' }, 'standard')).toBe('standard');
    expect(resolveProfileLayout({ kind: 'channel' }, 'standard')).toBe('standard');
  });

  it('falls back to standard for nothing stored or a value that is no layout', () => {
    expect(resolveProfileLayout({ kind: 'organization' }, null)).toBe('standard');
    expect(resolveProfileLayout({ kind: 'organization' })).toBe('standard');
    expect(resolveProfileLayout({ kind: 'personal' }, 'publication')).toBe('publication');
    expect(resolveProfileLayout({ kind: 'personal' }, 'channel')).toBe('standard');
  });

  it('ignores a stored layout on a remote account', () => {
    expect(resolveProfileLayout({ kind: 'personal', isFederated: true }, 'publication')).toBe(
      'standard',
    );
  });
});

describe('schemaOrgProfileType — a publication page presents a publisher', () => {
  it('is an Organization for a local publication of any kind', () => {
    expect(
      schemaOrgProfileType({ kind: 'personal', username: 'nate', layout: 'publication' }),
    ).toBe('Organization');
  });

  it('stays a Person for a local standard page of a personal account', () => {
    expect(schemaOrgProfileType({ kind: 'personal', username: 'nate', layout: 'standard' })).toBe(
      'Person',
    );
    expect(schemaOrgProfileType({ kind: 'personal', username: 'nate' })).toBe('Person');
  });

  it('keeps an organization an Organization on a standard page', () => {
    expect(
      schemaOrgProfileType({ kind: 'organization', username: 'acme', layout: 'standard' }),
    ).toBe('Organization');
  });

  it('never makes a remote account an Organization through the layout', () => {
    expect(
      schemaOrgProfileType({ kind: 'personal', username: 'a@b.social', layout: 'publication' }),
    ).toBe('Person');
    expect(
      schemaOrgProfileType({ kind: 'personal', isFederated: true, layout: 'publication' }),
    ).toBe('Person');
  });
});
