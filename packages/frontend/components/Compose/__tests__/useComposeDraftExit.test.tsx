import 'expo-router/build/testing-library/mocks';
import {
  ExpoRoot,
  type Href,
  ExperimentalStack,
  Slot,
  router,
  useIsFocused,
  useLocalSearchParams,
} from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { getRouteInfoFromState } from 'expo-router/build/global-state/getRouteInfoFromState';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { useLayoutEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { TextInput } from 'react-native';
import { useComposeDraftExit } from '../useComposeDraftExit';

// Keep the real Expo navigation, route removal and Android ownership registry.
// Only the dialog's presentation, app tabs and persistence are stand-ins.
const mockOpen = jest.fn();
const mockClose = jest.fn(() => editor.draftPrompt.onClose());
const mockSelect = jest.fn();
const mockLeaveTab = jest.fn();
const mockBack = jest.fn(() => (router.canGoBack() ? router.back() : router.replace('/')));
let mockPanel = false;
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenBack: () => mockBack }));
jest.mock('@oxy.so/bloom/dialog', () => ({
  useDialogControl: () => ({ open: mockOpen, close: mockClose }),
}));
jest.mock('@oxy.so/bloom/panel-routing', () => ({
  useOptionalPanelRouter: () => (mockPanel ? {} : null),
}));
jest.mock('@oxy.so/bloom/tab-pager', () => ({
  useTabPager: () => ({ selectTab: mockSelect, leaveTab: mockLeaveTab }),
}));

const save = jest.fn(async (_text: string) => {});
const discard = jest.fn(async () => {});
const report = jest.fn();
let editor: ReturnType<typeof useComposeDraftExit>;
let focused = false;
function Editor({ tab = false }: { tab?: boolean }) {
  const [text, setText] = useState('');
  const { editPostId } = useLocalSearchParams();
  const isFocused = useIsFocused();
  const exit = useComposeDraftExit(tab ? 'tab' : 'pushed', Boolean(text.trim()) && !editPostId, {
    t: (_key, fallback) => fallback,
    saveDraft: () => save(text),
    discardDraft: discard,
    reportError: report,
    notifyError: jest.fn(),
  });
  useLayoutEffect(() => {
    focused = isFocused;
    editor = exit;
  }, [exit, isFocused]);
  return <TextInput testID="draft" value={text} onChangeText={setText} />;
}

const context = getMockContext({
  _layout: () => <Slot />,
  '(app)/_layout': () => <ExperimentalStack screenOptions={{ headerShown: false }} />,
  '(app)/index': () => null,
  '(app)/watch': () => null,
  '(app)/compose': () => <Editor />,
  '(app)/write': () => <Editor tab />,
});
let tree: ReactTestRenderer;
const route = () => getRouteInfoFromState(navigationRef.getRootState()).pathnameWithParams;
const ownsBack = () => navigationRef.current?.isNativeBackNavigationOwned();
const input = () => tree.root.findByProps({ testID: 'draft' });
const type = async (text: string) => act(async () => input().props.onChangeText(text));
const back = async () => act(async () => router.back());
async function start(source: string, target?: Href) {
  await act(async () => {
    tree = create(<ExpoRoot context={context} location={source} />);
  });
  if (target) await act(async () => router.push(target));
}
function choose(label: string) {
  const { actions, onClose } = editor.draftPrompt;
  const action = actions.find((item) => item.label === label);
  if (!action) throw new Error(`Missing ${label}`);
  if (action.disabled) return;
  if (action.shouldCloseOnPress) onClose();
  return action.onPress?.();
}

beforeEach(() => {
  mockPanel = false;
  jest.clearAllMocks();
});
afterEach(() => act(() => tree?.unmount()));

it.each<[string, Href]>([
  ['/', '/compose?replyToPostId=feed-id'],
  ['/watch', '/compose?quotePostId=watch-id'],
])(
  'guards the first input from %s, restores editing and saves before replaying Back',
  async (source, href) => {
    await start(source, href);
    expect(ownsBack()).toBe(true);
    await type('first words');
    const original = input();
    expect(ownsBack()).toBe(false);
    await back();
    await back();
    expect(route()).toBe(href);
    expect(mockOpen).toHaveBeenCalledTimes(1);
    await act(async () => choose('Keep editing'));
    expect(focused).toBe(true);
    expect(input()).toBe(original);
    expect(input().props.value).toBe('first words');
    expect(editor.wasDraftResolved()).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    await type('updated words');
    await back();
    expect(mockOpen).toHaveBeenCalledTimes(2);
    await act(async () => choose('Save draft'));
    expect(save.mock.calls).toEqual([['updated words']]);
    expect(editor.wasDraftResolved()).toBe(true);
    expect(route()).toBe(source);
    expect(mockBack).not.toHaveBeenCalled();
  },
);

it('keeps blank and cleared pushed composers eligible for predictive Back', async () => {
  await start('/', '/compose');
  await type('word');
  expect(ownsBack()).toBe(false);
  await type('  ');
  expect(ownsBack()).toBe(true);
  await back();
  expect(route()).toBe('/');
  expect(mockOpen).not.toHaveBeenCalled();
});

it('finishes the expanded reply only after a successful decision and one dialog exit', async () => {
  const href = '/compose?replyToPostId=post&replyDraftToken=handoff';
  await start('/', href);
  await type('expanded reply');
  const { wasDraftResolved } = editor;
  await back();
  await act(async () => {
    editor.draftPrompt.onClose();
    editor.draftPrompt.onClose();
  });
  expect(wasDraftResolved()).toBe(false);
  expect(route()).toBe(href);
  await back();
  // Storage has finished but Bloom has not yet completed the exit animation.
  mockClose.mockImplementationOnce(() => {});
  await act(async () => choose('Save draft'));
  expect(wasDraftResolved()).toBe(true);
  expect(route()).toBe(href);
  await back();
  expect(mockOpen).toHaveBeenCalledTimes(2);
  await act(async () => {
    editor.draftPrompt.onClose();
    editor.draftPrompt.onClose();
  });
  expect(route()).toBe('/');
  expect(wasDraftResolved()).toBe(true);
  expect(save.mock.calls).toEqual([['expanded reply']]);
});

it('retries after a failed save and resumes the requested replacement after discard', async () => {
  await start('/', '/compose');
  await type('unsaved');
  await back();
  save.mockRejectedValueOnce(new Error('storage failed'));
  await act(async () => choose('Save draft'));
  expect(report).toHaveBeenCalledTimes(1);
  expect(route()).toBe('/compose');
  expect(input().props.value).toBe('unsaved');
  expect(editor.wasDraftResolved()).toBe(false);
  expect(ownsBack()).toBe(false);
  await act(async () => router.replace('/watch'));
  expect(mockOpen).toHaveBeenCalledTimes(2);
  expect(route()).toBe('/compose');
  await act(async () => choose('Discard'));
  expect(discard).toHaveBeenCalledTimes(1);
  expect(editor.wasDraftResolved()).toBe(true);
  expect(route()).toBe('/watch');
  expect(mockBack).not.toHaveBeenCalled();
});

it('accepts one decision across repeated header, system and dialog presses during a save', async () => {
  await start('/', '/compose');
  await type('draft');
  await act(async () => editor.dismiss());
  await back();
  expect(mockOpen).toHaveBeenCalledTimes(1);
  let resolveSave = () => {};
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveSave = resolve;
      }),
  );
  let saving: Promise<void> | void;
  await act(async () => {
    saving = choose('Save draft');
    await choose('Discard');
  });
  await back();
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(mockClose).not.toHaveBeenCalled();
  expect(editor.draftPrompt.dismissOnBack).toBe(false);
  expect(editor.draftPrompt.dismissOnBackdrop).toBe(false);
  expect(editor.draftPrompt.actions.every((action) => action.disabled)).toBe(true);
  expect(editor.draftPrompt.actions.find((action) => action.loading)?.label).toBe('Save draft');
  expect(discard).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(1);
  expect(route()).toBe('/compose');
  await act(async () => {
    resolveSave();
    await saving;
  });
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockClose).toHaveBeenCalledTimes(1);
  expect(route()).toBe('/');
});

it('does not replay Back from an unmounted editor when its pending save finishes', async () => {
  await start('/watch', '/compose?quotePostId=previous');
  await type('draft for previous account');
  await back();
  let finish = () => {};
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  let saving: Promise<void> | undefined;
  await act(async () => {
    saving = choose('Save draft');
  });
  await act(async () => tree.unmount());
  await start('/', '/compose?replyToPostId=next');
  await type('next draft');
  await act(async () => {
    finish();
    await saving;
  });
  expect(route()).toBe('/compose?replyToPostId=next');
  expect(ownsBack()).toBe(false);
  expect(input().props.value).toBe('next draft');
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();
});

it('drops a cancelled navigation and exits once on successful publication', async () => {
  await start('/', '/compose');
  await type('posted');
  await act(async () => router.replace('/watch'));
  await act(async () => editor.draftPrompt.onClose());
  await act(async () => {
    editor.leaveAfterPublish();
    editor.leaveAfterPublish();
  });
  expect(route()).toBe('/');
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  expect(editor.wasDraftResolved()).toBe(true);
});

it('allows a cold entry to leave via its original Home replacement', async () => {
  await start('/compose');
  await type('draft');
  await act(async () => editor.dismiss());
  await act(async () => choose('Discard'));
  expect(route()).toBe('/');
  expect(router.canGoBack()).toBe(false);
});

it('does not guard the Write tab or change its tab history contract', async () => {
  await start('/', '/write');
  await type('tab draft');
  expect(ownsBack()).toBe(true);
  await act(async () => editor.dismiss());
  expect(mockSelect).toHaveBeenCalledWith('index');
  await act(async () => editor.leaveAfterPublish());
  expect(mockLeaveTab).toHaveBeenCalledWith('write', 'index');
  expect(mockOpen).not.toHaveBeenCalled();
});

it('never blocks the parent Expo stack from a Deck column', async () => {
  mockPanel = true;
  await start('/', '/compose');
  await type('panel draft');
  expect(ownsBack()).toBe(true);
  await act(async () => editor.dismiss());
  expect(mockOpen).toHaveBeenCalledTimes(1);
  await act(async () => choose('Keep editing'));
  expect(input().props.value).toBe('panel draft');
});

it('does not prompt for the unchanged edit source', async () => {
  await start('/', '/compose?editPostId=post-id');
  await type('existing text');
  expect(ownsBack()).toBe(true);
  await back();
  expect(mockOpen).not.toHaveBeenCalled();
  expect(route()).toBe('/');
});
