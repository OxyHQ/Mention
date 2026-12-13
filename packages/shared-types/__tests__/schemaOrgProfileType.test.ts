import { describe, expect, test } from 'bun:test';
import { schemaOrgProfileType } from '../src/seo';

describe('schemaOrgProfileType with the account type Oxy gives an account', () => {
  test('follows accountType where nothing else decides', () => {
    expect(schemaOrgProfileType({ username: 'acme', accountType: 'organization' })).toBe(
      'Organization',
    );
    expect(schemaOrgProfileType({ username: 'ada', accountType: 'person' })).toBe('Person');
    // Oxy counts every non-personal account an organization, an unverified project included.
    expect(
      schemaOrgProfileType({ username: 'proj', kind: 'project', accountType: 'organization' }),
    ).toBe('Organization');
  });

  test('is what decides over the account kind when the caller has it', () => {
    expect(
      schemaOrgProfileType({ username: 'ada', kind: 'organization', accountType: 'person' }),
    ).toBe('Person');
    expect(
      schemaOrgProfileType({ username: 'ada', kind: 'personal', accountType: 'organization' }),
    ).toBe('Organization');
  });

  test('falls back to the kind when Oxy could not say', () => {
    expect(schemaOrgProfileType({ username: 'acme', kind: 'organization' })).toBe('Organization');
    expect(schemaOrgProfileType({ username: 'proj', kind: 'project' })).toBe('Person');
    expect(schemaOrgProfileType({ username: 'ada' })).toBe('Person');
  });

  test('never makes a remote account an organization, a bridge declares everyone a bot', () => {
    expect(
      schemaOrgProfileType({ username: 'bot@example.social', accountType: 'organization' }),
    ).toBe('Person');
    expect(
      schemaOrgProfileType({ username: 'x', isFederated: true, accountType: 'organization' }),
    ).toBe('Person');
  });

  test('keeps a publication page and a brand an organization whatever the type', () => {
    expect(
      schemaOrgProfileType({ username: 'ada', layout: 'publication', accountType: 'person' }),
    ).toBe('Organization');
    expect(schemaOrgProfileType({ username: 'Mention', accountType: 'person' })).toBe(
      'Organization',
    );
  });
});
