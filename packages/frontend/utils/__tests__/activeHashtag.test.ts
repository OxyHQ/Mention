import { activeCashtag, activeHashtag } from '../activeHashtag';

function at(text: string) {
  const [before, after] = text.split('|');
  return activeHashtag(before + after, before.length);
}

it.each([
  ['#bar|', { start: 0, query: 'bar' }],
  ['hola #Català|', { start: 5, query: 'Català' }],
  ['(#art| more', { start: 1, query: 'art' }],
  ['line\n#next_1|', { start: 5, query: 'next_1' }],
])('finds the hashtag being typed in %j', (text, expected) => {
  expect(at(text)).toEqual(expected);
});

it.each([
  '|',
  '#|',
  '#2026|',
  'word#tag|',
  'https://example.com/#section|',
  '##tag|',
  '#ta|g',
  '#tag done|',
])('offers nothing for %j', (text) => {
  expect(at(text)).toBeNull();
});

it.each(['$', '$f', '$Fa', '$fair', '⊜fa'])('completes %s from the local registry', (ticker) => {
  const before = `📝 (${ticker}`;
  const result = activeCashtag(`${before})`, before.length);
  expect(result).toMatchObject({
    start: '📝 ('.length,
    sign: ticker[0],
    symbols: [{ symbol: 'FAIR', name: 'FairCoin' }],
  });
});

it.each([
  'fair|',
  '#fair|',
  '$FAIR|',
  '⊜FAIR|',
  '$AX|',
  'US$|',
  '€$F|',
  '$5|',
  '$foo|',
  '$F|air',
  'é$Fa|',
  'https://example.com/$FA|',
  'https://example.com/?q=$F|',
])('leaves the keyboard alone for %s', (text) => {
  const [before, after] = text.split('|');
  expect(activeCashtag(before + after, before.length)).toBeNull();
});
