/**
 * The boot's word on push (`reportPushAvailability`, called by `server.ts`).
 *
 * Mention#2930: with no Firebase credential every notification is still written
 * to the inbox, nothing fails, and no phone ever rings. Production says so as an
 * error at boot; elsewhere (local, CI) a backend without push is legitimate.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  firebase: undefined as { serviceAccountBase64: string; projectId: string } | undefined,
  initializeApp: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('firebase-admin/app', () => ({ initializeApp: mocks.initializeApp, cert: vi.fn() }));
vi.mock('firebase-admin/messaging', () => ({ getMessaging: vi.fn() }));
vi.mock('../../config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../config')>()),
  getFirebaseConfig: () => mocks.firebase,
}));
vi.mock('../../utils/logger', () => ({
  logger: { error: mocks.error, warn: mocks.warn, info: vi.fn(), debug: vi.fn() },
}));

async function report(isProduction: boolean): Promise<boolean> {
  vi.resetModules();
  const { reportPushAvailability } = await import('../../utils/push');
  return reportPushAvailability(isProduction);
}

describe('reportPushAvailability', () => {
  beforeEach(() => {
    mocks.firebase = undefined;
    mocks.initializeApp.mockReset();
    mocks.error.mockReset();
    mocks.warn.mockReset();
  });

  it('is an error in production without a Firebase credential', async () => {
    expect(await report(true)).toBe(false);
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(String(mocks.error.mock.calls[0]?.[0])).toContain('PUSH IS OFF IN PRODUCTION');
    expect(String(mocks.error.mock.calls[0]?.[0])).toContain(
      '/oxy/_shared/FIREBASE_SERVICE_ACCOUNT_BASE64',
    );
  });

  it('is an error in production when Firebase fails to start', async () => {
    mocks.firebase = {
      serviceAccountBase64: Buffer.from('not json').toString('base64'),
      projectId: 'p',
    };
    expect(await report(true)).toBe(false);
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('PUSH IS OFF IN PRODUCTION'));
  });

  it('is only a warning outside production', async () => {
    expect(await report(false)).toBe(false);
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('Push disabled'));
  });

  it('says nothing when Firebase starts', async () => {
    mocks.firebase = {
      serviceAccountBase64: Buffer.from('{"project_id":"oxy"}').toString('base64'),
      projectId: 'oxy',
    };
    expect(await report(true)).toBe(true);
    expect(mocks.initializeApp).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'oxy' }));
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
