import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Button } from '@oxy.so/bloom/button';
import { HeaderActions, PageHeader, type HeaderAction } from '@oxy.so/bloom/page-header';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { ComposeHeader } from '../ComposeHeader';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ leading, actions }: { leading: ReactNode; actions: ReactNode }) => (
    <>
      {leading}
      {actions}
    </>
  ),
  HeaderActions: () => null,
}));

function setup() {
  const props = {
    title: 'Nueva publicación',
    onDismiss: jest.fn(),
    modeOptionsVisible: false,
    onToggleModeOptions: jest.fn(),
    draftsDisabled: false,
    onOpenDrafts: jest.fn(),
    onClear: jest.fn(),
  };
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(<ComposeHeader {...props} presentation="pushed" />);
  });
  return { tree, props };
}

it('keeps exactly one exit on the composer tab and pushed page and takes no second safe inset', () => {
  const { tree, props } = setup();
  const header = () => tree.root.findByType(PageHeader).props;
  expect(header()).toMatchObject({
    safeArea: false,
    titleAlign: 'center',
    title: expect.objectContaining({
      props: expect.objectContaining({
        role: 'heading',
        numberOfLines: 2,
        children: 'Nueva publicación',
      }),
    }),
    onBack: props.onDismiss,
    leading: null,
  });
  header().onBack();
  act(() => tree.update(<ComposeHeader {...props} presentation="tab" />));
  expect(header().onBack).toBeNull();
  const close = tree.root.findByType(Button);
  expect(close.props).toMatchObject({
    leadingIcon: OxyClose,
    accessibilityLabel: 'compose.close.a11y',
    testID: 'compose-close',
  });
  close.props.onPress();
  expect(props.onDismiss).toHaveBeenCalledTimes(2);
  act(() => tree.unmount());
});

it('lets Bloom move the trailing actions into overflow without changing their state or handlers', () => {
  const { tree, props } = setup();
  const actions = (): HeaderAction[] => tree.root.findByType(HeaderActions).props.actions;
  expect(actions().map((action) => action.id)).toEqual(['mode', 'drafts', 'clear']);
  expect(actions()[0]).toMatchObject({ selected: false, label: 'compose.showModeOptions.a11y' });
  expect(actions()[1].disabled).toBe(false);
  for (const action of actions()) {
    expect(action.essential).toBeFalsy();
    expect(action.overflow).not.toBe('never');
    action.onPress();
  }
  expect(props.onToggleModeOptions).toHaveBeenCalledTimes(1);
  expect(props.onOpenDrafts).toHaveBeenCalledTimes(1);
  expect(props.onClear).toHaveBeenCalledTimes(1);
  act(() => {
    tree.update(
      <ComposeHeader {...props} presentation="pushed" modeOptionsVisible draftsDisabled />,
    );
  });
  expect(actions()[0]).toMatchObject({
    id: 'mode',
    selected: true,
    label: 'compose.hideModeOptions.a11y',
  });
  expect(actions()[1]).toMatchObject({ id: 'drafts', disabled: true });
  act(() => tree.unmount());
});
