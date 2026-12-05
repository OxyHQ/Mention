import { CrowdSourceTransportError } from '@crowdsource.you/core';
import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReputationIdentityBinding } from '../../middleware/reputationIdentityBinding';

type Fields = Record<string, unknown>;

const person = (id: string): Fields => ({ user: { id }, accessToken: `token-${id}` });

function setup(bind = vi.fn(async (_token: string) => {})) {
  const middleware = createReputationIdentityBinding(bind);
  const send = async (fields: Fields) => {
    const next = vi.fn();
    middleware(fields as unknown as Request, {} as Response, next);
    expect(next).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { bind, send };
}

describe('reputation identity binding', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("binds a person once, with their own token, and only on a person's own session", async () => {
    const { bind, send } = setup();

    await send(person('a'));
    await send(person('a'));
    // The same person operating an organization.
    await send({ ...person('org'), oxyActor: { actorAccountId: 'a' } });
    await send({ ...person('b'), mcp: {} });
    await send({ ...person('c'), capability: {} });
    await send({ ...person('d'), serviceApp: {} });
    await send({ user: { id: 'e' } });

    expect(bind.mock.calls).toEqual([['token-a']]);
  });

  it('pauses everyone after a retryable refusal, then tries again', async () => {
    const { bind, send } = setup(
      vi
        .fn(async (_token: string) => {})
        .mockRejectedValueOnce(new CrowdSourceTransportError('reputation is off')),
    );

    await send(person('a'));
    await send(person('b'));
    expect(bind).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await send(person('a'));
    expect(bind).toHaveBeenCalledTimes(2);
  });
});
