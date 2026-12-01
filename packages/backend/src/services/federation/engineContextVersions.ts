/**
 * The `@context` literals of the `@oxy.so/federation` versions whose queued
 * activities may still be waiting for delivery. The delivery policy compares the
 * serialised value, so the key order here is part of the literal.
 *
 * 3.4.0 added `movedTo`. Drop the 3.3.0 literal once no release built on it has
 * queued anything for longer than the delivery retry window (about three days).
 */
const alsoKnownAs = { '@id': 'as:alsoKnownAs', '@type': '@id' };
const movedTo = { '@id': 'as:movedTo', '@type': '@id' };

const laterTerms = {
  sensitive: 'as:sensitive',
  toot: 'http://joinmastodon.org/ns#',
  votersCount: 'toot:votersCount',
  misskey: 'https://misskey-hub.net/ns#',
  fedibird: 'http://fedibird.com/ns#',
  quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
  quoteUri: { '@id': 'fedibird:quoteUri', '@type': '@id' },
  quoteUrl: { '@id': 'as:quoteUrl', '@type': '@id' },
  _misskey_quote: { '@id': 'misskey:_misskey_quote', '@type': '@id' },
  Link: 'as:Link',
};

function engineContext(terms: Record<string, unknown>): unknown[] {
  return ['https://www.w3.org/ns/activitystreams', 'https://w3id.org/security/v1', terms];
}

export function engineContextVersions(): unknown[] {
  return [
    // 3.3.0
    engineContext({ alsoKnownAs, ...laterTerms }),
    // 3.4.0
    engineContext({ alsoKnownAs, movedTo, ...laterTerms }),
  ];
}
