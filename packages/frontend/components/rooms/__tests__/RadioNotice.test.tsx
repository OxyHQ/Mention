import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { RadioNotice } from '../RadioNotice';

const mockRequestRemoval = jest.fn();
jest.mock('@/lib/syraApi', () => ({
  roomsService: { requestRadioRemoval: (...args: unknown[]) => mockRequestRemoval(...args) },
}));
const mockOpenExternalLink = jest.fn();
jest.mock('@/utils/openExternalLink', () => ({
  openExternalLink: (...args: unknown[]) => mockOpenExternalLink(...args),
}));
// Bloom's Button and Textarea pull in the reanimated native runtime, which jest has
// none of; small stand-ins keep the props the notice drives (`onPress`, `disabled`,
// `loading`, `onChangeText`) and nothing else.
jest.mock('@oxy.so/bloom/button', () => {
  const { Pressable, Text: MockText } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Button: ({
      children,
      onPress,
      disabled,
    }: {
      children: React.ReactNode;
      onPress?: () => void;
      disabled?: boolean;
    }) => (
      <Pressable testID={String(children)} onPress={disabled ? undefined : onPress}>
        <MockText>{children}</MockText>
      </Pressable>
    ),
  };
});
jest.mock('@oxy.so/bloom/textarea', () => {
  const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Textarea: (props: Record<string, unknown>) => <TextInput multiline {...props} /> };
});
const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));

const STRINGS: Record<string, string> = {
  'agora.radio.label': 'Emisión oficial de {{station}}, reproducida desde su web',
  'agora.radio.officialSite': 'Sitio oficial',
  'agora.radio.requestRemoval': 'Retirar',
  'agora.radio.removalPrompt': '¿Por qué debería retirarse?',
  'agora.radio.removalSend': 'Enviar',
  'agora.radio.removalCancel': 'Cancelar',
  'agora.radio.removalSent': 'Gracias',
  'agora.radio.removalFailed': 'No se pudo',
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
const text = () => JSON.stringify(renderer.toJSON());
const pressable = (label: string) =>
  renderer.root.find(
    (node) => node.props.testID === label && typeof node.props.onPress === 'function',
  );

beforeEach(() => {
  mockRequestRemoval.mockReset();
  mockOpenExternalLink.mockReset();
  mockToast.mockReset();
  act(() => {
    renderer = TestRenderer.create(<RadioNotice radio={radio} />);
  });
});
afterEach(() => act(() => renderer.unmount()));

describe('RadioNotice', () => {
  it('says whose broadcast it is and that it plays from their website', () => {
    expect(text()).toContain('Emisión oficial de Radio Ejemplo, reproducida desde su web');
  });

  it("opens the station's official site through the safe external opener", () => {
    act(() => pressable('Sitio oficial').props.onPress());
    expect(mockOpenExternalLink).toHaveBeenCalledWith('https://radio.example.org');
  });

  it('files a Retirar request with the reason, then thanks the person', async () => {
    mockRequestRemoval.mockResolvedValue(true);
    act(() => pressable('Retirar').props.onPress());
    const input = renderer.root.find((node) => typeof node.props.onChangeText === 'function');
    act(() => input.props.onChangeText('Somos la emisora y no lo autorizamos'));
    await act(async () => pressable('Enviar').props.onPress());

    expect(mockRequestRemoval).toHaveBeenCalledWith(
      'station-1',
      'Somos la emisora y no lo autorizamos',
    );
    expect(mockToast).toHaveBeenCalledWith('Gracias', { type: 'success' });
    expect(text()).not.toContain('Enviar');
  });

  it('reports a request that could not be sent and keeps the form open', async () => {
    mockRequestRemoval.mockResolvedValue(false);
    act(() => pressable('Retirar').props.onPress());
    const input = renderer.root.find((node) => typeof node.props.onChangeText === 'function');
    act(() => input.props.onChangeText('motivo'));
    await act(async () => pressable('Enviar').props.onPress());

    expect(mockToast).toHaveBeenCalledWith('No se pudo', { type: 'error' });
    expect(text()).toContain('Enviar');
  });

  it('cannot send an empty reason', () => {
    act(() => pressable('Retirar').props.onPress());
    // The send button is disabled until there is a reason to send.
    expect(() => pressable('Enviar')).toThrow();
    expect(mockRequestRemoval).not.toHaveBeenCalled();
  });
});
