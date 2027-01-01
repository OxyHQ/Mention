import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { HomeMarkButton } from '../HomeMarkButton';

const mockOffset = jest.fn(() => 0);
const mockScroll = jest.fn();
const mockViewportScroll = jest.fn();
const mockToggle = jest.fn();
const mockRefresh = jest.fn();
let mockVisible = true;
let mockReduced = false;
jest.mock('@oxy.so/bloom/screen', () => ({
  useFrontScroller: () => () => ({ offset: mockOffset, scrollToOffset: mockScroll }),
  useScreenViewport: () => ({ scrollTo: mockViewportScroll }),
  useScreenVisible: () => mockVisible,
}));
jest.mock('@oxy.so/bloom/hooks', () => ({ usePrefersReducedMotion: () => mockReduced }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const originalPlatform = Platform.OS;
let root: TestRenderer.ReactTestRenderer;
function tree(open = true) {
  return (
    <HomeMarkButton
      tabsId="feeds"
      tabsOpen={open}
      onToggleTabs={mockToggle}
      onRefresh={mockRefresh}
    >
      {null}
    </HomeMarkButton>
  );
}

function mount(os: typeof Platform.OS = 'ios') {
  Platform.OS = os;
  act(() => {
    root = TestRenderer.create(tree());
  });
}

const props = () => root.root.findByProps({ testID: 'mention-home-mark' }).props;
const press = (event: object = {}) => act(() => props().onPress(event));
const wait = (ms = 600) =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });
const command = (actionName: string) =>
  act(() => props().onAccessibilityAction({ nativeEvent: { actionName } }));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockOffset.mockReturnValue(0);
  mockVisible = true;
  mockReduced = false;
});

afterEach(() => {
  act(() => root.unmount());
  Platform.OS = originalPlatform;
  jest.useRealTimers();
});

it('folds the strip once at the top, without reloading or making a scroll jump', () => {
  mount();
  press();
  wait(140);
  expect(mockToggle).not.toHaveBeenCalled();
  wait();
  expect(mockToggle).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(mockScroll).not.toHaveBeenCalled();
});

it('only returns to the top when the reader is away', () => {
  mockOffset.mockReturnValue(110);
  mount('android');
  press();
  wait();
  expect(mockScroll).toHaveBeenCalledWith(0);
  expect(mockToggle).not.toHaveBeenCalled();
  expect(mockRefresh).not.toHaveBeenCalled();
});

it.each([0, 350])('refreshes once for a double tap from %i and never folds the strip', (offset) => {
  mockOffset.mockReturnValue(offset);
  mount();
  press();
  wait(150);
  press();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  wait();
  expect(mockScroll).toHaveBeenCalledTimes(1);
  expect(mockScroll).toHaveBeenCalledWith(0);
  expect(mockToggle).not.toHaveBeenCalled();
  expect(mockRefresh).toHaveBeenCalledTimes(1);
});

it('keeps the two named accessibility actions independent of the primary gesture', () => {
  mount('android');
  expect(props().accessibilityActions).toEqual([
    { name: 'toggleTabs', label: 'header.hideTabs' },
    { name: 'refresh', label: 'header.refresh' },
  ]);
  mockOffset.mockReturnValue(200);
  press();
  command('toggleTabs');
  wait();
  expect(mockToggle).toHaveBeenCalledTimes(1);
  expect(mockScroll).not.toHaveBeenCalled();
  act(() => root.update(tree(false)));
  expect(props().accessibilityActions[0].label).toBe('header.showTabs');
  expect(props()['aria-expanded']).toBe(false);
  command('refresh');
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockScroll).toHaveBeenCalledWith(0);
});

it('handles keyboard and assistive activations immediately and respects reduced motion', () => {
  mockReduced = true;
  mount('web');
  expect(props()['aria-keyshortcuts']).toBe('Shift+Enter');
  expect(props()['aria-controls']).toBe('feeds');
  press({ key: 'Enter' });
  press({ key: ' ' });
  press({ nativeEvent: { detail: 0 } });
  expect(mockToggle).toHaveBeenCalledTimes(3);
  press({ key: 'Enter', shiftKey: true });
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  mockOffset.mockReturnValue(90);
  press({ key: 'Enter' });
  expect(mockViewportScroll).toHaveBeenCalledTimes(2);
  expect(mockViewportScroll).toHaveBeenCalledWith({ y: 0, animated: false });
  expect(mockScroll).not.toHaveBeenCalled();
  wait();
  expect(mockToggle).toHaveBeenCalledTimes(3);
});

it('cancels a pending press before a covered route could move the next screen', () => {
  mount();
  press();
  mockVisible = false;
  act(() => root.update(tree()));
  wait();
  expect(mockToggle).not.toHaveBeenCalled();
  expect(mockScroll).not.toHaveBeenCalled();
  expect(mockRefresh).not.toHaveBeenCalled();
});
