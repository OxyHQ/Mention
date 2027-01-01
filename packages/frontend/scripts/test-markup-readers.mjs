// Run against the same resolved dependencies as the Expo and test entry points.
// These are real modules. Jest's SVG mock cannot catch a mismatched selector adapter.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const frontend = createRequire(import.meta.url);
const from = (owner, name) => createRequire(owner.resolve(name));

test('the SVG selector traverses a nested element and matches its class', () => {
  const svg = from(frontend, 'react-native-svg');
  const css = from(svg, 'css-select');
  const { Element } = css('domhandler');
  const path = new Element('path', { class: 'selected' });
  const group = new Element('g', {}, [path]);
  path.parent = group;
  const { selectAll } = svg('css-select');
  assert.deepEqual(selectAll('g > path.selected', [group], { xmlMode: true }), [path]);
});

test('the Expo preset can read document and fragment resources', () => {
  const preset = from(frontend, '@oxy.so/app-preset/metro');
  const { parse, parseFragment, serialize } = preset('parse5');
  const html = '<title>Mención</title>';
  assert.ok(serialize(parse(html)).includes(html));
  assert.equal(serialize(parseFragment(html)), html);
});

for (const [name, owner] of [
  ['frontend', frontend],
  ['Expo', from(frontend, 'jest-expo')],
]) {
  test(`${name} JSDOM can parse and serialize a document`, () => {
    const { JSDOM } = from(owner, 'jest-environment-jsdom')('jsdom');
    const { window } = new JSDOM('<main></main>');
    try {
      const main = window.document.querySelector('main');
      main.innerHTML = '<p>Fotos 📷</p>';
      assert.equal(main.textContent, 'Fotos 📷');
      assert.equal(main.innerHTML, '<p>Fotos 📷</p>');
    } finally {
      window.close();
    }
  });
}
