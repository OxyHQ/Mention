import '@/test-support/nativeBloomMotion';
import { useLayoutEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BloomThemeProvider, useTheme } from '@oxy.so/bloom/theme';
import { Button } from '@oxy.so/bloom/button';
import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import { FloatingSection } from '@oxy.so/bloom/layout';
import { NewPostsPill } from '../NewPostsPill';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, { count }: { count: number }) =>
      `${count}${key === 'feed.newPostsOverflow' ? '+' : ''} new posts`,
  }),
}));

const faces = [{ id: 'a' }, { id: 'b' }];
let color: string;
function Prompt({
  count,
  overflow = false,
  onPress,
}: {
  count: number;
  overflow?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  useLayoutEffect(() => {
    color = theme.colors.tertiary;
  }, [theme]);
  return (
    <NewPostsPill count={count} overflow={overflow} faces={faces} inset={94} onPress={onPress} />
  );
}
it('floats the translated count, author stack and arrow as a single action', () => {
  const press = jest.fn();
  const tree = (count: number, overflow = false) => (
    <BloomThemeProvider fonts={false}>
      <Prompt onPress={press} count={count} overflow={overflow} />
    </BloomThemeProvider>
  );
  let view!: ReactTestRenderer;
  act(() => {
    view = create(tree(2));
  });
  expect(view.root.findByType(FloatingSection).props.inset).toBe(94);
  expect(view.root.findByType(AccountAvatarGroup).props).toMatchObject({
    items: faces,
    ringColor: color,
    max: 3,
  });
  const button = view.root.findByType(Button);
  expect(button.props).toMatchObject({ accessibilityLabel: '2 new posts', tone: 'action' });
  expect(button.props.icon).toBeDefined();
  act(() => button.props.onPress());
  expect(press).toHaveBeenCalledTimes(1);
  act(() => view.update(tree(20, true)));
  expect(view.root.findByType(Button).props.accessibilityLabel).toBe('20+ new posts');
  act(() => view.update(tree(0)));
  expect(view.root.findAllByType(FloatingSection)).toHaveLength(0);
  act(() => view.unmount());
});
