import { describe, expect, it } from 'vitest';
import { formatPushForNotification } from '../../utils/push';

describe('out-of-band notification privacy', () => {
  it.each(['post', 'reply', 'mention', 'quote', 'boost'])(
    'keeps %s body text behind the authenticated read',
    async (type) => {
      const push = await formatPushForNotification(
        { id: 'notice', type, entityId: 'post', entityType: 'post', actorId: 'author' },
        { actor: async () => ({ name: { displayName: 'Ada' } }) },
      );
      expect(push.data).not.toHaveProperty('preview');
      expect(push.body).not.toContain('undefined');
      expect(push.body).toMatch(/^Ada /);
    },
  );

  it('tells of a chat request without any of the message', async () => {
    const push = await formatPushForNotification(
      {
        id: 'notice',
        type: 'chat_request',
        entityId: 'author',
        entityType: 'profile',
        actorId: 'author',
      },
      { actor: async () => ({ name: { displayName: 'Ada' } }) },
    );
    expect(push.body).toBe('Ada sent you a message');
    expect(push.data).toMatchObject({ type: 'chat_request', entityType: 'profile' });
  });
});
