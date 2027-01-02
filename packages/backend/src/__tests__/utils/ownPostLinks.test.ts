import { describe, expect, it } from 'vitest';
import { OWN_POST_HOSTS, ownPostLinkId, ownPostLinks } from '../../utils/ownPostLinks';

const ID = '01a2d57c-e509-729c-bf93-eb8b850f8778';
const HOST = OWN_POST_HOSTS[0];

describe('ownPostLinkId', () => {
  it.each([
    `https://${HOST}/p/${ID}`,
    `https://www.${HOST}/p/${ID}/`,
    `http://${HOST.toUpperCase()}/p/${ID}?utm_source=x#reply`,
    `https://${HOST}/ap/users/alice/posts/${ID}`,
  ])('reads the post out of %s', (url) => {
    expect(ownPostLinkId(url)).toBe(ID);
  });

  it.each([
    `https://example.com/p/${ID}`,
    `https://${HOST}.example.com/p/${ID}`,
    `https://${HOST}/p/${ID}/boost`,
    `https://${HOST}/@alice`,
    `https://${HOST}/p/`,
    `ftp://${HOST}/p/${ID}`,
    'not a url',
  ])('does not take %s for one of our posts', (url) => {
    expect(ownPostLinkId(url)).toBeUndefined();
  });

  it('counts every web host of the instance', () => {
    for (const host of OWN_POST_HOSTS) expect(ownPostLinkId(`https://${host}/p/${ID}`)).toBe(ID);
  });
});

it('ownPostLinks keeps the text order and each link as it was written', () => {
  const first = `https://${HOST}/p/one?s=1`;
  const second = `https://${HOST}/ap/users/bob/posts/two`;
  expect(ownPostLinks(`see ${first}, then https://example.com/p/no and ${second}.`)).toEqual([
    { url: first, postId: 'one' },
    { url: second, postId: 'two' },
  ]);
});
