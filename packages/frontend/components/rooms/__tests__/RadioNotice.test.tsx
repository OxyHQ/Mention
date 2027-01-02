import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { RadioNotice } from '../RadioNotice';

const mockOpenExternalLink = jest.fn();
jest.mock('@/utils/openExternalLink', () => ({
  openExternalLink: (...args: unknown[]) => mockOpenExternalLink(...args),
}));
// Bloom's Button pulls in the reanimated native runtime, which jest has none of; a
// stand-in keeps the props the notice drives.
jest.mock('@oxy.so/bloom/button', () => {
  const { Pressable, Text: MockText } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Button: ({ children, onPress }: { children: React.ReactNode; onPress?: () => void }) => (
      <Pressable testID={String(children)} onPress={onPress}>
        <MockText>{children}</MockText>
      </Pressable>
    ),
  };
});

const STRINGS: Record<string, string> = {
  'agora.radio.label': 'Emisión oficial de {{station}}, reproducida desde su web',
  'agora.radio.officialSite': 'Sitio oficial',
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { station?: string }) =>
      (STRINGS[key] ?? key).replace('{{station}}', options?.station ?? ''),
  }),
}));

const radio = {
  id: 'station-1',
  stationName: 'Radio Ejemplo',
  officialSiteUrl: 'https://radio.example.org',
};

let renderer: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  mockOpenExternalLink.mockReset();
  act(() => {
    renderer = TestRenderer.create(<RadioNotice radio={radio} />);
  });
});
afterEach(() => act(() => renderer.unmount()));

describe('RadioNotice', () => {
  it('says whose broadcast it is and that it plays from their website', () => {
    expect(JSON.stringify(renderer.toJSON())).toContain(
      'Emisión oficial de Radio Ejemplo, reproducida desde su web',
    );
  });

  it("opens the station's official site through the safe external opener", () => {
    const link = renderer.root.find(
      (node) => node.props.testID === 'Sitio oficial' && typeof node.props.onPress === 'function',
    );
    act(() => link.props.onPress());
    expect(mockOpenExternalLink).toHaveBeenCalledWith('https://radio.example.org');
  });

  it('offers nothing to remove or report: the room is taken down by Syra, not from here', () => {
    expect(JSON.stringify(renderer.toJSON())).not.toMatch(/Retirar|removal/i);
  });
});
