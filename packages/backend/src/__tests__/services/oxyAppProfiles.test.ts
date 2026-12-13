import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OxyApiError } from '@oxy.so/core';

/**
 * Mention's one contact with Oxy's per-application profile contract
 * (OxyHQ/oxy docs/identity/app-profiles.md): which calls it makes and as whom,
 * what it refuses before sending, and how Oxy's refusals come back.
 */

const serviceRequest = vi.hoisted(() => vi.fn());
const actingRequest = vi.hoisted(() => vi.fn());
const actingFor = vi.hoisted(() => vi.fn(() => ({ request: actingRequest })));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ serviceRequest, actingFor }),
}));

import {
  AppProfileError,
  appProfilePatchSchema,
  readAppProfile,
  updateAppProfile,
} from '../../services/accounts/oxyAppProfiles';

const RESOLVED = {
  userId: 'user/1',
  accountType: 'organization',
  profile: {
    displayName: 'Ada',
    avatar: null,
    bio: 'Hello',
    links: [{ url: 'https://example.com', title: '' }],
  },
  source: { displayName: 'app', avatar: 'oxy', bio: 'oxy', links: 'oxy' },
  supports: { displayName: true, avatar: true, bio: true, links: true, bioMaxLength: 500 },
  version: 3,
};

function refusal(status: number, code: string, message = code): OxyApiError {
  return new OxyApiError(message, { status, code });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('readAppProfile', () => {
  it("reads the account's profile as Mention's own workload, never cached", async () => {
    serviceRequest.mockResolvedValue(RESOLVED);

    await expect(readAppProfile('user/1')).resolves.toEqual(RESOLVED);

    expect(serviceRequest).toHaveBeenCalledWith(
      'GET',
      '/app-profiles/self/users/user%2F1',
      undefined,
      { cache: false },
    );
    expect(actingFor).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not the contract rather than trust it', async () => {
    serviceRequest.mockResolvedValue({ ...RESOLVED, accountType: 'robot' });

    await expect(readAppProfile('user-1')).rejects.toThrow();
  });

  it('answers an unknown, archived or surface-less account as one not-found', async () => {
    serviceRequest.mockRejectedValue(refusal(404, 'APP_PROFILE_NOT_FOUND'));

    await expect(readAppProfile('user-1')).rejects.toMatchObject({
      name: 'AppProfileError',
      status: 404,
      code: 'APP_PROFILE_NOT_FOUND',
    });
  });

  it('lets an outage through as an outage, not as "no profile"', async () => {
    const outage = refusal(503, 'SERVICE_UNAVAILABLE');
    serviceRequest.mockRejectedValue(outage);

    await expect(readAppProfile('user-1')).rejects.toBe(outage);
  });
});

describe('updateAppProfile', () => {
  it('acts for the named account, sends the patch once and answers the new profile', async () => {
    actingRequest.mockResolvedValue({ ...RESOLVED, version: 4 });
    const patch = {
      bio: { source: 'app' as const, value: 'Hello' },
      displayName: { source: 'oxy' as const },
    };

    const updated = await updateAppProfile(
      { accountId: 'user-1', requesterAccountId: 'owner-1' },
      patch,
    );

    expect(actingFor).toHaveBeenCalledWith({ accountId: 'user-1', requesterAccountId: 'owner-1' });
    expect(actingRequest).toHaveBeenCalledWith('PATCH', '/app-profiles/self/users/user-1', patch, {
      cache: false,
      retry: false,
    });
    expect(updated.version).toBe(4);
  });

  it.each([
    [400, 'FIELD_NOT_SUPPORTED_FOR_APP', /can't override/],
    [403, 'APP_PROFILE_SCOPE_REQUIRED', /isn't allowed/],
    [403, 'NAME_VERIFIED_LOCKED', /verified/],
    [404, 'APP_PROFILE_NOT_FOUND', /couldn't find/],
    [409, 'APP_PROFILE_VERSION_CONFLICT', /changed somewhere else/],
  ])('says what Oxy refused with %i %s, in words fit to show', async (status, code, message) => {
    actingRequest.mockRejectedValue(refusal(status, code, 'Oxy internal wording'));

    const error = await updateAppProfile({ accountId: 'user-1' }, { bio: { source: 'oxy' } }).catch(
      (thrown) => thrown,
    );

    expect(error).toBeInstanceOf(AppProfileError);
    expect(error).toMatchObject({ status, code });
    expect(error.message).toMatch(message);
    expect(error.message).not.toContain('Oxy internal wording');
  });

  it("passes on Oxy's validation sentence for a value it refused", async () => {
    actingRequest.mockRejectedValue(refusal(400, 'VALIDATION_ERROR', 'bio is too long'));

    await expect(
      updateAppProfile({ accountId: 'user-1' }, { bio: { source: 'app', value: 'x' } }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_APP_PROFILE',
      message: 'bio is too long',
    });
  });

  it('does not turn any other failure into a refusal', async () => {
    const outage = refusal(502, 'BAD_GATEWAY');
    actingRequest.mockRejectedValue(outage);

    await expect(
      updateAppProfile({ accountId: 'user-1' }, { bio: { source: 'oxy' } }),
    ).rejects.toBe(outage);
  });
});

describe('appProfilePatchSchema', () => {
  it('takes each of the four fields as a return to Oxy or an override', () => {
    const patch = {
      displayName: { source: 'app', value: 'Ada' },
      avatar: { source: 'oxy' },
      bio: { source: 'app', value: '' },
      links: { source: 'app', value: [{ url: 'https://example.com', title: 'Site' }] },
    };
    expect(appProfilePatchSchema.parse(patch)).toEqual(patch);
  });

  it.each([
    ['an empty edit', {}],
    ['the owner-only link choice', { linkToOtherProfiles: true, bio: { source: 'oxy' } }],
    ['a field Oxy does not name', { location: { source: 'oxy' } }],
    ['an override with no value', { bio: { source: 'app' } }],
    ['a reset that carries a value', { bio: { source: 'oxy', value: 'x' } }],
    ['a source that is neither', { bio: { source: 'other', value: 'x' } }],
    ['a value of the wrong type', { links: { source: 'app', value: 'https://example.com' } }],
  ])('refuses %s', (_name, body) => {
    expect(appProfilePatchSchema.safeParse(body).success).toBe(false);
  });
});
