import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Button } from '@oxy.so/bloom/button';
import { useCaptionLanguage } from '../captionPreference';
import { WatchCaptionsToggle } from '../WatchCaptionsToggle';

const mockSet = jest.fn();
jest.mock('@/utils/storage', () => ({
  Storage: { get: async () => null, set: (...args: unknown[]) => mockSet(...args) },
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'es' } }),
}));

const captions = ['en', 'es'].map((language) => ({ language, label: language, url: language }));
let player: string | null;
function Player() {
  [player] = useCaptionLanguage();
  return null;
}

it('turns the player’s subtitles on in the reader’s language, and off', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <>
        <Player />
        <WatchCaptionsToggle captions={captions} />
      </>,
    );
  });
  const toggle = () => tree.root.findByType(Button).props;
  expect(toggle().pressed).toBe(false);
  act(() => toggle().onPress());
  expect(player).toBe('es');
  expect(toggle().pressed).toBe(true);
  act(() => toggle().onPress());
  expect(player).toBeNull();
  expect(mockSet.mock.calls.map(([, language]) => language)).toEqual(['es', null]);

  act(() => tree.update(<WatchCaptionsToggle captions={[]} />));
  expect(tree.root.findAllByType(Button)).toHaveLength(0);
});
