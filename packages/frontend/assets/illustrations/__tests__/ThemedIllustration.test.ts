import media from '../empty-states/media.svg.json';
import { paintIllustration } from '../ThemedIllustration';

const palette = {
  surface: '#ffffff',
  vivid: '#ff0000',
  secondary: '#0000ff',
};

test('resolves compiled fills, strokes and gradient stops without recoloring unmarked paint', () => {
  const svg =
    '<svg><defs><linearGradient id="art"><stop stop-color="#333" data-bloom-paints="stop-color:surface:50:#333"/><stop stop-color="#333"/></linearGradient></defs>' +
    '<path fill="#000" stroke="#000000" data-bloom-paints="fill:vivid:60:#000;stroke:secondary:50:#000000"/>' +
    '<path fill="url(#art)" stroke="#000000"/></svg>';

  const actual = paintIllustration(svg, palette);
  expect(actual).toContain('<stop stop-color="rgb(153,153,153)"/><stop stop-color="#333"/>');
  expect(actual).toContain('<path fill="rgb(153,0,0)" stroke="rgb(0,0,128)"/>');
  expect(actual).toContain('<path fill="url(#art)" stroke="#000000"/>');
  expect(actual).not.toContain('data-bloom-paints');
});

test('still colors flat paths in legacy illustration bundles', () => {
  expect(
    paintIllustration(
      '<path fill="#220000" data-bloom-role="vivid" data-bloom-strength="100"/>',
      palette,
    ),
  ).toBe('<path fill="rgb(255,0,0)"/>');
});

test('preserves the Multimedia gradient geometry and recolors its selected stops', () => {
  const actual = paintIllustration(media, palette);
  expect(media).toContain('data-bloom-paints="stop-color:');
  expect(actual).toContain('stop-color="rgb(');
  expect(actual).not.toContain('data-bloom-paints');
  expect(actual.match(/<clipPath\b/g)).toEqual(media.match(/<clipPath\b/g));
});
