import { FlatList, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { LanguagePickerSheet } from '../LanguagePickerSheet.bloom';
import { toElement } from '@oxy.so/bloom-language';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/search', () => ({
  ...jest.requireActual('@oxy.so/bloom/search'),
  // The language hands Bloom's Search its change as `onValueChange`, JSX as `onChangeText`.
  Search: (props: {
    onChangeText?: (text: string) => void;
    onValueChange?: (text: string) => void;
  }) => {
    const { TextInput } = require('react-native');
    return <TextInput {...props} onChangeText={props.onChangeText ?? props.onValueChange} />;
  },
}));
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: () => null,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/item', () => ({
  ...jest.requireActual('@oxy.so/bloom/item'),
  Item: () => null,
}));
jest.mock('@oxy.so/bloom/icons/RiCloseLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiCloseLine'),
  RiCloseLine: () => null,
}));

let tree: TestRenderer.ReactTestRenderer;

beforeEach(() => {
  act(() => {
    tree = TestRenderer.create(
      toElement(LanguagePickerSheet({ usedTags: [], onSelect: () => {}, onClose: () => {} })),
    );
  });
});
afterEach(() => act(() => tree.unmount()));

function search(query: string): string[] {
  act(() => tree.root.findByType(TextInput).props.onChangeText(query));
  return tree.root.findByType(FlatList).props.data.map((item: { tag: string }) => item.tag);
}

it('finds a language by its name typed without accents', () => {
  expect(search('espanol')).toEqual(['es-ES', 'es-419']);
  expect(search('PORTUGUES')).toEqual(['pt-BR', 'pt-PT']);
});

it('still finds a language by its name typed with accents', () => {
  expect(search('Español')).toEqual(['es-ES', 'es-419']);
});
