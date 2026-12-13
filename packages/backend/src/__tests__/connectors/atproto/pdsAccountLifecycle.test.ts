import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AtprotoAccountRow } from '../../../db/atproto/accountRepository';

const rows = new Map<string, AtprotoAccountRow>();
const taken = new Set<string>();

vi.mock('../../../db/atproto/accountRepository', () => ({
  findAccountByUser: vi.fn(async (id: string) => rows.get(id) ?? null),
  claimHandle: vi.fn(async (oxyUserId: string, username: string, handle: string) => {
    if (taken.has(handle)) return false;
    const previous = rows.get(oxyUserId);
    rows.set(oxyUserId, {
      oxyUserId,
      username,
      handle,
      did: previous?.did ?? null,
      status: 'provisioning',
      lastError: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return true;
  }),
  recordAccountDid: vi.fn(async (id: string, did: string) => {
    rows.set(id, { ...(rows.get(id) as AtprotoAccountRow), did });
  }),
  setAccountStatus: vi.fn(async (id: string, status: AtprotoAccountRow['status']) => {
    rows.set(id, { ...(rows.get(id) as AtprotoAccountRow), status });
  }),
  recordAccountError: vi.fn(async (id: string, lastError: string) => {
    rows.set(id, { ...(rows.get(id) as AtprotoAccountRow), lastError });
  }),
  deleteAccountRecords: vi.fn(async () => undefined),
}));

const sharing = vi.fn(async () => 'enabled');
vi.mock('../../../services/federation/fediverseSharing', () => ({
  getFediverseSharingStateById: () => sharing(),
}));

vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ users: { get: async () => ({ username: 'Some_One' }) } }),
}));

vi.mock('../../../connectors/atproto/pds/accountPassword', () => ({
  pdsAccountPassword: (id: string) => `password-${id}`,
}));

const oxy = { oxyRotationKey: vi.fn(async () => 'did:key:zQ3shOxy'), registerWithOxy: vi.fn() };
vi.mock('../../../connectors/atproto/pds/oxyIdentity', async (importOriginal) => ({
  LinkedBlueskyAccount: (
    await importOriginal<typeof import('../../../connectors/atproto/pds/oxyIdentity')>()
  ).LinkedBlueskyAccount,
  oxyRotationKey: (id: string) => oxy.oxyRotationKey(id),
  registerWithOxy: (...args: unknown[]) => oxy.registerWithOxy(...args),
}));

vi.mock('../../../connectors/atproto/pds/sessions', () => ({ forgetAccessToken: vi.fn() }));

// The opening writes are queued while the account is still provisioning.
const opening = vi.fn(async (account: { oxyUserId: string }) => {
  expect(rows.get(account.oxyUserId)?.status).toBe('provisioning');
  return 3;
});
vi.mock('../../../connectors/atproto/outbound/outbound', () => ({
  queueInitialRepository: (account: { oxyUserId: string; did: string }) => opening(account),
}));

const refreshOwnAccounts = vi.fn();
vi.mock('../../../connectors/atproto/ownAccounts', () => ({
  ownBlueskyAccounts: { refresh: () => refreshOwnAccounts() },
}));

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const pds = {
  resolveHandle: vi.fn(async (): Promise<string | null> => null),
  createInviteCode: vi.fn(async () => 'invite-1'),
  createAccount: vi.fn(async () => ({ did: DID, handle: 'x', accessJwt: 'a', refreshJwt: 'r' })),
  accountExists: vi.fn(async () => true),
  updateAccountHandle: vi.fn(async () => undefined),
  setDeactivated: vi.fn(async () => undefined),
  deleteAccount: vi.fn(async () => undefined),
};
vi.mock('../../../connectors/atproto/pds/pdsClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/pds/pdsClient')>()),
  pdsClient: pds,
}));

const { enrollAccount, provisionAccount, provisionalHandle, tearDownAccount } = await import(
  '../../../connectors/atproto/pds/accountLifecycle'
);

beforeEach(() => {
  rows.clear();
  taken.clear();
  vi.clearAllMocks();
  sharing.mockResolvedValue('enabled');
  pds.resolveHandle.mockResolvedValue(null);
  pds.accountExists.mockResolvedValue(true);
});

describe('enrollAccount', () => {
  it('claims the derived handle of a sharing account', async () => {
    expect(await enrollAccount('u1')).toEqual({ enrolled: true, handle: 'some-one.mention.earth' });
    expect(rows.get('u1')?.status).toBe('provisioning');
  });

  it('takes the next number when the label is held', async () => {
    taken.add('some-one.mention.earth');
    expect(await enrollAccount('u1')).toEqual({
      enrolled: true,
      handle: 'some-one-2.mention.earth',
    });
  });

  it('skips someone who linked their own Bluesky account: they migrate it instead', async () => {
    const { LinkedBlueskyAccount } = await import('../../../connectors/atproto/pds/oxyIdentity');
    oxy.oxyRotationKey.mockRejectedValueOnce(new LinkedBlueskyAccount());
    expect(await enrollAccount('u1')).toEqual({ enrolled: false, reason: 'linked_bluesky' });
    expect(rows.size).toBe(0);
  });

  it('enrolls nobody whose sharing is off, or while Oxy cannot say', async () => {
    sharing.mockResolvedValue('disabled');
    expect(await enrollAccount('u1')).toEqual({ enrolled: false, reason: 'sharing_off' });
    sharing.mockResolvedValue('unavailable');
    expect(await enrollAccount('u1')).toEqual({ enrolled: false, reason: 'unavailable' });
    expect(rows.size).toBe(0);
  });
});

describe('provisionAccount', () => {
  it("creates the account with Oxy's key first, then moves it to its handle and registers it", async () => {
    await enrollAccount('u1');
    const account = await provisionAccount('u1');

    expect(pds.createAccount).toHaveBeenCalledWith({
      handle: provisionalHandle('u1'),
      email: 'u1@accounts.pds.mention.org',
      password: 'password-u1',
      inviteCode: 'invite-1',
      recoveryKey: 'did:key:zQ3shOxy',
    });
    expect(pds.updateAccountHandle).toHaveBeenCalledWith(DID, 'some-one.mention.earth');
    expect(oxy.registerWithOxy).toHaveBeenCalledWith('u1', DID, 'some-one.mention.earth');
    expect(opening).toHaveBeenCalledWith({ oxyUserId: 'u1', did: DID });
    expect(account).toMatchObject({ did: DID, status: 'active' });
    expect(refreshOwnAccounts).toHaveBeenCalled();
  });

  it('stays provisioning when the profile and history cannot be queued, so a rerun queues them', async () => {
    await enrollAccount('u1');
    opening.mockRejectedValueOnce(new Error('No queue for Bluesky repository writes'));
    await expect(provisionAccount('u1')).rejects.toThrow('No queue');
    expect(rows.get('u1')).toMatchObject({
      status: 'provisioning',
      lastError: 'No queue for Bluesky repository writes',
    });
    await provisionAccount('u1');
    expect(opening).toHaveBeenCalledTimes(2);
    expect(rows.get('u1')?.status).toBe('active');
  });

  it('finds an account a dead run already created instead of creating a second', async () => {
    await enrollAccount('u1');
    pds.resolveHandle.mockResolvedValue(DID);
    await provisionAccount('u1');
    expect(pds.createAccount).not.toHaveBeenCalled();
    expect(rows.get('u1')).toMatchObject({ did: DID, status: 'active' });
  });

  it('keeps the account provisioning, with the reason, when a step fails', async () => {
    await enrollAccount('u1');
    pds.updateAccountHandle.mockRejectedValueOnce(new Error('handle did not resolve'));
    await expect(provisionAccount('u1')).rejects.toThrow('handle did not resolve');
    expect(rows.get('u1')).toMatchObject({
      did: DID,
      status: 'provisioning',
      lastError: 'handle did not resolve',
    });
  });

  it('refuses to bring a deleted account back until Oxy signs PLC operations', async () => {
    await enrollAccount('u1');
    await provisionAccount('u1');
    await tearDownAccount('u1');
    await enrollAccount('u1');
    pds.accountExists.mockResolvedValue(false);
    await expect(provisionAccount('u1')).rejects.toThrow(/not built yet/);
  });

  it('gives every account its own provisional handle within 18 characters', () => {
    const handle = provisionalHandle('u1');
    expect(handle).toMatch(/^p[a-z2-7]{12}\.pds\.mention\.org$/);
    expect(handle.split('.')[0].length).toBeLessThanOrEqual(18);
    expect(provisionalHandle('u2')).not.toBe(handle);
  });
});

describe('tearDownAccount', () => {
  it('deactivates, then deletes the repository, keeping the DID', async () => {
    await enrollAccount('u1');
    await provisionAccount('u1');
    await tearDownAccount('u1');
    expect(pds.setDeactivated).toHaveBeenCalledWith(DID, true);
    expect(pds.deleteAccount).toHaveBeenCalledWith(DID);
    expect(rows.get('u1')).toMatchObject({ did: DID, status: 'deleted' });
  });

  it('does nothing for an account that was never enrolled or is already deleted', async () => {
    await tearDownAccount('nobody');
    expect(pds.deleteAccount).not.toHaveBeenCalled();
  });
});
