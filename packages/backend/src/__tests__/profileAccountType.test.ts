import { beforeEach, describe, expect, it, vi } from 'vitest';

/** `withAccountType`: the account type of a profile page, read once beside the profile and never required. */

const readAppProfile = vi.hoisted(() => vi.fn());
vi.mock('../services/accounts/oxyAppProfiles', () => ({ readAppProfile }));

import { withAccountType } from '../services/webshell/profileAccountType';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('withAccountType', () => {
  it('adds the account type Oxy gives a local account', async () => {
    readAppProfile.mockResolvedValue({ accountType: 'organization' });

    await expect(withAccountType({ id: 'user-1', username: 'acme' })).resolves.toEqual({
      id: 'user-1',
      username: 'acme',
      accountType: 'organization',
    });
    expect(readAppProfile).toHaveBeenCalledWith('user-1');
  });

  it('never asks for a remote account', async () => {
    for (const profile of [
      { id: 'a', username: 'bob@example.social' },
      { id: 'b', username: 'bob', isFederated: true },
      { id: 'c', username: 'bob', type: 'federated' },
    ]) {
      await expect(withAccountType(profile)).resolves.toBe(profile);
    }
    expect(readAppProfile).not.toHaveBeenCalled();
  });

  it('leaves the profile as it is when Oxy cannot say, rather than failing the page', async () => {
    readAppProfile.mockRejectedValue(new Error('Oxy is down'));
    const profile = { id: 'user-1', username: 'acme' };

    await expect(withAccountType(profile)).resolves.toBe(profile);
  });
});
