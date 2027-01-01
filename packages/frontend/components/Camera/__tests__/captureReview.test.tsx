import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { CaptureReview } from '../CaptureReview';
const mockPlayer = { play: jest.fn(), pause: jest.fn() };
jest.mock('expo-video', () => ({ useVideoPlayer: () => mockPlayer }));
jest.mock('@oxy.so/bloom/video-view', () => ({ VideoView: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function reviewProps() {
  return {
    capture: { uri: 'file:///clip.mp4', kind: 'video' as const, mimeType: 'video/mp4' },
    sessionPending: false,
    onPublish: jest.fn(),
    onAddText: jest.fn(),
    onRetake: jest.fn(),
    busy: false,
    uploadFailed: false,
    publishFailed: false,
  };
}

beforeEach(() => jest.clearAllMocks());

test('pauses video review during the transfer and resumes after failure', () => {
  const props = reviewProps();
  let renderer: ReactTestRenderer;
  act(() => {
    renderer = create(<CaptureReview {...props} />);
  });
  expect(mockPlayer.play).toHaveBeenCalledTimes(1);
  act(() =>
    renderer.update(
      <CaptureReview {...props} busy uploadProgress={{ phase: 'hash', loaded: 50, total: 100 }} />,
    ),
  );
  expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
  const progress = renderer!.root.findAllByProps({ accessibilityRole: 'progressbar' })[0];
  expect(progress.props.accessibilityLabel).toBe('camera.preparing');
  expect(progress.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 50 });
  act(() => renderer.update(<CaptureReview {...props} uploadFailed />));
  expect(mockPlayer.play).toHaveBeenCalledTimes(2);
  act(() => renderer.unmount());
});

test('retakes stay local while restoring or signed out, and only a ready account sees upload actions', () => {
  const props = reviewProps();
  const onSignIn = jest.fn();
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<CaptureReview {...props} sessionPending />);
  });
  expect(renderer.root.findAllByType(Loading)).toHaveLength(1);
  expect(renderer.root.findAllByType(Button)).toHaveLength(0);
  const retake = () =>
    renderer.root.findAllByProps({ accessibilityLabel: 'camera.retake' })[0].props.onPress();
  act(retake);
  expect(props.onRetake).toHaveBeenCalledTimes(1);
  act(() => renderer.update(<CaptureReview {...props} onSignIn={onSignIn} />));
  const action = renderer.root.findByType(Button);
  expect(action.props.children).toBe('auth.banner.signIn');
  act(() => action.props.onPress());
  expect(onSignIn).toHaveBeenCalledTimes(1);
  act(retake);
  expect(props.onRetake).toHaveBeenCalledTimes(2);
  act(() => renderer.update(<CaptureReview {...props} />));
  expect(renderer.root.findAllByType(Button).map((button) => button.props.children)).toEqual([
    'camera.addText',
    'camera.publish',
  ]);
  expect(props.onPublish).not.toHaveBeenCalled();
  expect(props.onAddText).not.toHaveBeenCalled();
  expect(mockPlayer.pause).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});
