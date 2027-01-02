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
  'agora.radio.licence': 'Licencia: {{licence}}',
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { station?: string; licence?: string }) =>
      (STRINGS[key] ?? key)
        .replace('{{station}}', options?.station ?? '')
        .replace('{{licence}}', options?.licence ?? ''),
  }),
}));

const radio = {
  id: 'station-1',
  stationName: 'Radio Ejemplo',
  officialSiteUrl: 'https://radio.example.org',
};

const licensed = {
  ...radio,
  licence: { name: 'CC BY-NC-SA 4.0', url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' },
};

let renderer: TestRenderer.ReactTestRenderer;
const show = (value: typeof radio & { licence?: { name: string; url: string } }) => {
  act(() => renderer?.unmount());
  act(() => {
    renderer = TestRenderer.create(<RadioNotice radio={value} />);
  });
};
beforeEach(() => {
  mockOpenExternalLink.mockReset();
  show(radio);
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

  it('names a licensed station and links its licence (CC BY-NC-SA), with no Boost or ad in the room', () => {
    show(licensed);
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain('Radio Ejemplo');
    expect(text).toContain('Licencia: CC BY-NC-SA 4.0');
    const link = renderer.root.find(
      (node) =>
        node.props.testID === 'Licencia: CC BY-NC-SA 4.0' &&
        typeof node.props.onPress === 'function',
    );
    act(() => link.props.onPress());
    expect(mockOpenExternalLink).toHaveBeenCalledWith(
      'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    );
    expect(text).not.toMatch(/boost|sponsor|advert/i);
  });

  it('has no licence line for a station without one', () => {
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Licencia');
  });

  it('offers nothing to remove or report: the room is taken down by Syra, not from here', () => {
    expect(JSON.stringify(renderer.toJSON())).not.toMatch(/Retirar|removal/i);
  });
});
