import { schemaOrgEntityType } from '@/lib/profileSchemaOrg';

describe('schemaOrgEntityType', () => {
  it('describes people as a Person and brands as an Organization, as the server does', () => {
    expect(schemaOrgEntityType({})).toBe('Person');
    expect(schemaOrgEntityType({ kind: 'personal' })).toBe('Person');
    expect(schemaOrgEntityType({ kind: 'project' })).toBe('Person');
    expect(schemaOrgEntityType({ kind: 'project', verified: true })).toBe('Organization');
    expect(schemaOrgEntityType({ kind: 'organization' })).toBe('Organization');
    expect(schemaOrgEntityType({ kind: 'channel' })).toBe('Organization');
    expect(schemaOrgEntityType({ kind: 'project', username: 'oxyos' })).toBe('Organization');
    // A bridge declares everyone it mirrors a bot.
    expect(schemaOrgEntityType({ kind: 'bot', username: 'someone@x.com' })).toBe('Person');
    expect(schemaOrgEntityType({ kind: 'organization', isFederated: true })).toBe('Person');
  });
});
