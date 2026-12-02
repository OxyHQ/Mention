import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { PrivateMentionConversation } from '@mention/shared-types';
import { toElement } from '@oxy.so/bloom-language/core';
import { PrivateMentionRow } from '../PrivateMentionRow.bloom';

const mockListItem = jest.fn((_props: Record<string, unknown>) => null);
jest.mock('@oxy.so/bloom/list', () => ({
  ListItem: (props: Record<string, unknown>) => mockListItem(props),
}));
const mockPush = jest.fn();
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@oxy.so/services/ui/client', () => ({ User: {} }));
jest.mock('@oxy.so/bloom-data', () => ({
  ...jest.requireActual('@oxy.so/bloom-data'),
  useEntities: (_entity: unknown, ids: readonly string[]) => ids.map(() => undefined),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue?: string } & Record<string, unknown> = {}) =>
      (options.defaultValue ?? _key).replace(/\{\{(\w+)\}\}/g, (_m, name) =>
        String(options[name] ?? ''),
      ),
  }),
}));

const conversation = {
  rootId: 'root-1',
  participantIds: ['ana', 'luis'],
  lastActivityAt: '2026-12-01T10:00:00Z',
  latestPost: {
    id: 'post-1',
    user: { id: 'ana', username: 'ana', name: { displayName: 'Ana Ruiz' } },
    content: { text: 'See you there' },
  },
} as unknown as PrivateMentionConversation;

/**
 * Bloom's `ListItem` draws `conversation.marker` itself, so it must be a React element: a
 * language node there is an object React refuses ("Objects are not valid as a React child").
 */
it('hands ListItem a React element as the lock marker', () => {
  act(() => {
    TestRenderer.create(toElement(PrivateMentionRow({ conversation, viewerId: 'luis' })));
  });
  const props = mockListItem.mock.calls.at(-1)?.[0] as {
    conversation: { marker: unknown; name: string; preview: { text: string } };
    testID: string;
  };
  expect(isValidElement(props.conversation.marker)).toBe(true);
  expect(props.conversation.name).toBe('Ana Ruiz and 1 more');
  expect(props.conversation.preview.text).toBe('See you there');
  expect(props.testID).toBe('private-mention-root-1');
});
