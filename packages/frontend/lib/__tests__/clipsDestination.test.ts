import { activeClipLocation, clipAddress, clipsDestination } from '../clipsDestination';

it('keeps the attachment in shares and updates only the primary clips tab when paging', () => {
  expect(clipAddress('abc', 0)).toBe('/clips/abc/0');
  expect(clipAddress('ab/c', 3)).toBe('/clips/ab%2Fc/3');
  expect(clipAddress('abc')).toBe('/clips/abc');
  const start = 'https://mention.org/clips?postId=a&mediaIndex=1&src=profile#reel';
  expect(activeClipLocation(start, 'a', 1)).toBeUndefined();
  expect(activeClipLocation(start, 'b', 0)).toBe(
    'https://mention.org/clips?postId=b&mediaIndex=0&src=profile#reel',
  );
  expect(activeClipLocation('https://mention.org/watch/clips', 'b', 1)).toBeUndefined();
});

it('keeps the post and its media index when handing off to the player tab', () => {
  expect(clipsDestination(['abc'])).toEqual({ pathname: '/clips', params: { postId: 'abc' } });
  expect(clipsDestination(['abc', '0'])).toEqual({
    pathname: '/clips',
    params: { postId: 'abc', mediaIndex: '0' },
  });
  expect(clipsDestination('abc/2')).toEqual(clipsDestination(['abc', '2']));
});

it.each(['', 'abc/-1', '../1', 'abc/2.5', 'abc/1/2', 'abc/NaN', 'abc/99999999999999999'])(
  'ignores malformed targets (%s)',
  (target) => expect(clipsDestination(target)).toBe('/clips'),
);
