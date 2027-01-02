import type React from 'react';
import { createInstance } from 'i18next';
import en from '@/locales/en.json';
import es from '@/locales/es.json';
import TestRenderer, { act } from 'react-test-renderer';
import { EngagementAction } from '@oxy.so/bloom/engagement-bar';

import { PostQuickSend } from '../postQuickSend';
import PostActions from '../PostActions';

/**
 * The action bar is Bloom's `EngagementBar`; what is Mention's is the WIRING —
 * which count lands on which action, which state paints it, and that a
 * rejected like reaches the bar as a rejection (so it neither buzzes nor
 * animates). Bloom's own suite covers how an action draws and animates.
 */

// Host names, so the tree reads as the bar Mention builds. The bar renders its
// `trailing` group after its children, as Bloom's does.
jest.mock('@oxy.so/bloom/engagement-bar', () => {
  const { createElement } = require('react');
  return {
    EngagementBar: ({ children, trailing, ...props }: { children: unknown; trailing: unknown }) =>
      createElement('EngagementBar', props, children, trailing),
    EngagementAction: 'EngagementAction',
  };
});

jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenu: 'DropdownMenu',
  DropdownMenuContent: 'DropdownMenuContent',
  DropdownMenuItem: 'DropdownMenuItem',
  DropdownMenuTrigger: 'DropdownMenuTrigger',
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));

const noop = () => undefined;
const translations = createInstance();
void translations.init({
  lng: 'en-US',
  resources: { 'en-US': { translation: en } },
  initAsync: false,
});

function renderBar(
  props: Partial<React.ComponentProps<typeof PostActions>> = {},
  targets?: React.ContextType<typeof PostQuickSend>,
) {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <PostQuickSend.Provider value={targets}>
        <PostActions
          t={translations.t}
          engagement={{ replies: 2, likes: 3, boosts: 1, saves: 0 }}
          onReply={noop}
          onRepost={noop}
          onLike={noop}
          onSave={noop}
          onShare={noop}
          {...props}
        />
      </PostQuickSend.Provider>,
    );
  });
  if (!renderer) throw new Error('render produced no tree');
  return renderer;
}

const action = (renderer: TestRenderer.ReactTestRenderer, label: string) =>
  renderer.root.find(
    (node) => String(node.type) === 'EngagementAction' && node.props.accessibilityLabel === label,
  ).props;

describe('PostActions', () => {
  it('opens the same lazy recipient tray from Share or Send without replacing either tap', () => {
    const onShare = jest.fn();
    const onSendInAllo = jest.fn();
    const recent = jest.fn(() => []);
    const options = { label: 'Send in Allo', recent };
    const targets = jest.fn(() => options);
    const renderer = renderBar({ postId: 'story', onShare, onSendInAllo }, targets);
    const share = action(renderer, 'Share');
    const send = action(renderer, 'Send in Allo');
    expect(share.quickSend).toBe(options);
    expect(send.quickSend).toBe(options);
    expect(targets.mock.calls).toEqual([['story', 'Send in Allo', undefined]]);
    share.onPress();
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(onSendInAllo).not.toHaveBeenCalled();
    send.onPress();
    expect(onSendInAllo).toHaveBeenCalledTimes(1);
    expect(recent).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('offers quick recipients even if Share is the only action for sending a link', () => {
    const options = { label: 'Send in Allo', recent: jest.fn(() => []) };
    const renderer = renderBar({ postId: 'only-share' }, () => options);
    expect(action(renderer, 'Share').quickSend).toBe(options);
    expect(options.recent).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('keeps the public Share tap when the viewer has no suggestions provider', () => {
    const renderer = renderBar({ postId: 'one', onSendInAllo: noop });
    expect(action(renderer, 'Share').quickSend).toBeUndefined();
    expect(action(renderer, 'Share').onPress).toBe(noop);
    act(() => renderer.unmount());
  });

  it('anchors the Watch share menu in place of the ordinary Share action', () => {
    const renderer = renderBar({
      presentation: 'watch',
      shareAction: <EngagementAction icon={() => null} accessibilityLabel="Share at time" />,
    });
    const labels = renderer.root
      .findAllByType(EngagementAction)
      .map((node) => node.props.accessibilityLabel);
    expect(labels.slice(-2)).toEqual(['Share at time', 'Save']);
    expect(labels).not.toContain('Share');
    act(() => renderer.unmount());
  });

  it('keeps the Watch controls in one scrollable row so Save cannot overlap the Gemies action', () => {
    const ask = jest.fn();
    const save = jest.fn();
    const renderer = renderBar({
      presentation: 'watch',
      onSave: save,
      extraAction: (
        <EngagementAction icon={() => null} accessibilityLabel="Ask Gemies" onPress={ask} />
      ),
    });
    const controls = renderer.root.findAll((node) => String(node.type) === 'EngagementAction');
    expect(controls.slice(-3).map(({ props }) => props.accessibilityLabel)).toEqual([
      'Share',
      'Ask Gemies',
      'Save',
    ]);
    action(renderer, 'Ask Gemies').onPress();
    action(renderer, 'Save').onPress();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it.each(['post', 'watch', 'video'] as const)(
    'puts the Boost button right after Repost in the %s bar',
    (presentation) => {
      const renderer = renderBar({
        presentation,
        onSendInAllo: noop,
        promotionAction: <EngagementAction icon={() => null} accessibilityLabel="Boost" />,
      });
      const labels = renderer.root
        .findAllByType(EngagementAction)
        .map((node) => node.props.accessibilityLabel);
      expect(labels.slice(0, 4)).toEqual(['Like', 'Reply', 'Repost options', 'Boost']);
      act(() => renderer.unmount());
    },
  );

  afterEach(() => {});

  it('puts each count on its own action and passes a rejected like back to the bar', () => {
    const onLike = jest.fn(() => false);
    const renderer = renderBar({ onLike, isBoosted: true });
    expect(action(renderer, 'Like')).toMatchObject({
      count: 3,
      active: false,
      popOnActivate: true,
    });
    expect(action(renderer, 'Reply').count).toBe(2);
    // A post boosted once must not read as boosted by nobody (OxyHQ/Mention#1140).
    expect(action(renderer, 'Repost options')).toMatchObject({ count: 1, active: true });
    expect(action(renderer, 'Save').count).toBe(0);
    expect(action(renderer, 'Like').onPress()).toBe(false);
    act(() => renderer.unmount());
  });

  it('keeps the visible like count on the heart for a liked post', () => {
    const renderer = renderBar({ isLiked: true });
    expect(action(renderer, 'Like')).toMatchObject({ count: 3, active: true });
  });

  it('uses the caller locale for screen-reader labels without another per-row subscription', () => {
    const spanish = createInstance();
    void spanish.init({
      lng: 'es-ES',
      resources: { 'es-ES': { translation: es } },
      initAsync: false,
    });
    const renderer = renderBar({ t: spanish.t });
    expect(action(renderer, 'Me gusta').count).toBe(3);
    expect(action(renderer, 'Compartir').onPress).toBe(noop);
    expect(renderer.root.findAll((node) => node.props.accessibilityLabel === 'Like')).toHaveLength(
      0,
    );
    act(() => renderer.unmount());
  });
});

it('uses the same animated actions vertically on video and keeps Save visible and Share in overflow', () => {
  const onLike = jest.fn(() => false);
  const onSave = jest.fn();
  const onShare = jest.fn();
  const renderer = renderBar({
    presentation: 'video',
    onLike,
    onSave,
    onShare,
    onSendInAllo: noop,
  });
  const bar = renderer.root.find((node) => String(node.type) === 'EngagementBar');
  expect(bar.props).toMatchObject({ orientation: 'vertical', size: 'lg', tone: 'onImage' });
  expect(bar.findAll((node) => String(node.type) === 'EngagementAction')).toHaveLength(5);
  expect(action(renderer, 'Like')).toMatchObject({
    popOnActivate: true,
    rollCount: true,
    count: 3,
  });
  expect(action(renderer, 'Like').onPress()).toBe(false);
  const entries = renderer.root.findAll((node) => String(node.type) === 'DropdownMenuItem');
  expect(entries).toHaveLength(1);
  act(() => action(renderer, 'Save').onPress());
  act(() => entries[0].props.onPress());
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onShare).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});
