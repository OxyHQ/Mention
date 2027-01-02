import { composePostDestination, legacyVideoDestination } from '../legacyPostLinks';

it.each([
  undefined,
  null,
  1,
  '',
  '..',
  ' a',
  ['a'],
  'x/y',
  'x\\y',
  '%2F',
  '#f',
  'a?b',
  'a'.repeat(129),
])('discards a missing, repeated or unsafe identifier (%p)', (id) => {
  expect(composePostDestination('replyToPostId', id)).toBe('/');
  expect(legacyVideoDestination(id, '0')).toBe('/clips');
});

it('accepts the identifiers in pre-migration links and preserves an omitted index', () => {
  for (const postId of ['69b85ff8a08af16d4b87155e', '01943b27-d000-762a-9235-157b9bc81254']) {
    expect(legacyVideoDestination(postId, undefined)).toEqual({
      pathname: '/clips',
      params: { postId },
    });
    expect(legacyVideoDestination(postId, '3')).toEqual({
      pathname: '/clips',
      params: { postId, mediaIndex: '3' },
    });
  }
});

it.each(['', '-1', '1.5', '1e2', '9007199254740992', ['1', '2'], '1/2'])(
  'rejects an ambiguous or invalid attachment selector (%p)',
  (index) => expect(legacyVideoDestination('post', index)).toBe('/clips'),
);
