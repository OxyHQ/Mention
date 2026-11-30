import type React from 'react';
import { Modal } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { EventEditor } from '../EventEditor';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';

const mockDialogProps: Record<string, unknown>[] = [];

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en-US' },
  }),
}));

/**
 * The Dialog stands in for bloom's, recording what the editor handed it. It is a
 * passthrough so the form below still renders — but a passthrough ONLY: the
 * assertions check the props, and separately that no RN `Modal` is anywhere in
 * the tree, so reintroducing a hand-rolled shell fails rather than merely
 * looking different.
 */
jest.mock('@oxy.so/bloom/dialog', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/dialog'),
    Dialog: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
      mockDialogProps.push(props);
      return <View testID="bloomDialog">{props.children}</View>;
    },
    useDialogControl: () => ({ open: jest.fn(), close: jest.fn() }),
  };
});

/**
 * Bloom's pickers own their popup; the editor's contract is only the value it
 * hands them and what it does with the value they report, so they are stubs
 * that expose their props.
 */
jest.mock('@oxy.so/bloom/date-picker', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/date-picker'),
    DatePicker: (props: Record<string, unknown>) => <View {...props} />,
  };
});

jest.mock('@oxy.so/bloom/field', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/field'),
    Field: ({ children }: { children?: React.ReactNode }) => <View>{children}</View>,
  };
});
jest.mock('@oxy.so/bloom/text-field', () => {
  const { Text, TextInput, View } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/text-field'),
    TextField: ({ children }: { children?: React.ReactNode }) => <View>{children}</View>,
    TextFieldHint: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
      <Text testID={testID ?? 'eventEditorNameHint'}>{children}</Text>
    ),
    TextFieldInput: (props: Record<string, unknown>) => <TextInput {...props} />,
  };
});
jest.mock('@oxy.so/bloom/button', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) => (
      <Pressable {...props}>
        <Text>{children}</Text>
      </Pressable>
    ),
  };
});
jest.mock('@oxy.so/bloom/textarea', () => {
  const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/textarea'),
    Textarea: (props: Record<string, unknown>) => <TextInput multiline {...props} />,
  };
});

jest.mock('@oxy.so/bloom/theme', () => {
  const theme = {
    colors: {
      border: '#333',
      card: '#fff',
      text: '#000',
      textSecondary: '#666',
      textTertiary: '#999',
    },
  };
  return {
    ...jest.requireActual('@oxy.so/bloom/theme'),
    useTheme: () => theme,
    readThemePaint: () => ({ theme, paint: theme.colors }),
  };
});

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const noop = () => {};

/**
 * The Save action the editor hands the Dialog's header, as Bloom's Button
 * draws it: the header takes a language element, so it is rendered to reach
 * the button's own props.
 */
function headerSave(): { disabled?: boolean; onPress: () => void } {
  const header = mockDialogProps.at(-1)?.header as { right: React.ReactElement };
  let drawn!: TestRenderer.ReactTestRenderer;
  act(() => {
    drawn = TestRenderer.create(
      <BloomThemeProvider fonts={false}>{header.right}</BloomThemeProvider>,
    );
  });
  const button = drawn.root.findAll(
    (n) => n.props.testID === 'eventEditorSave' && typeof n.type !== 'string',
  )[0];
  if (!button) throw new Error('no Save action in the header');
  return button.props as { disabled?: boolean; onPress: () => void };
}

const renderEditor = (
  date: string,
  onDateChange: (next: string) => void,
  name = 'Launch party',
  onSave: () => void = noop,
) => {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <EventEditor
          visible
          name={name}
          date={date}
          location=""
          description=""
          onNameChange={noop}
          onDateChange={onDateChange}
          onLocationChange={noop}
          onDescriptionChange={noop}
          onSave={onSave}
          onClose={noop}
        />
      </BloomThemeProvider>,
    );
  });
  if (!tree) throw new Error('EventEditor failed to render');
  return tree;
};

const findInput = (tree: TestRenderer.ReactTestRenderer) => {
  const node = tree.root.findAll(
    (n) => n.props.testID === 'eventEditorTimeField' && n.props.onChangeText,
  )[0];
  if (!node) throw new Error('time input not rendered');
  return node;
};

describe('EventEditor date field', () => {
  const findPicker = (tree: TestRenderer.ReactTestRenderer, testID: string) => {
    const node = tree.root.findAll(
      (n) => n.props.testID === testID && typeof n.type !== 'string',
    )[0];
    if (!node) throw new Error(`${testID} not rendered`);
    return node;
  };

  it('hands the picker the local day and keeps the event time when a new day is applied', () => {
    const onDateChange = jest.fn();
    // 18:45 local — the picker hands back midnight, so the merge is what
    // preserves the time the user already chose.
    const original = new Date(2026, 4, 3, 18, 45, 30);
    const tree = renderEditor(original.toISOString(), onDateChange);

    const picker = findPicker(tree, 'eventEditorDatePicker');
    const shown = picker.props.value as Date;
    expect([
      shown.getFullYear(),
      shown.getMonth(),
      shown.getDate(),
      shown.getHours(),
      shown.getMinutes(),
    ]).toEqual([2026, 4, 3, 0, 0]);

    act(() => {
      picker.props.onChange(new Date(2026, 6, 19));
    });

    expect(onDateChange).toHaveBeenCalledTimes(1);
    const merged = new Date(onDateChange.mock.calls[0][0]);
    expect([
      merged.getFullYear(),
      merged.getMonth(),
      merged.getDate(),
      merged.getHours(),
      merged.getMinutes(),
      merged.getSeconds(),
    ]).toEqual([2026, 6, 19, 18, 45, 30]);

    act(() => tree.unmount());
  });

  it('shows the time as 24h HH:mm and keeps the day when a new time is typed', () => {
    const onDateChange = jest.fn();
    const tree = renderEditor(new Date(2026, 4, 3, 8, 5).toISOString(), onDateChange);

    const field = findInput(tree);
    expect(field.props.value).toBe('08:05');

    act(() => {
      field.props.onChangeText('21:30');
    });
    expect(onDateChange).toHaveBeenCalledTimes(1);
    const merged = new Date(onDateChange.mock.calls[0][0]);
    expect([
      merged.getFullYear(),
      merged.getMonth(),
      merged.getDate(),
      merged.getHours(),
      merged.getMinutes(),
    ]).toEqual([2026, 4, 3, 21, 30]);

    act(() => tree.unmount());
  });

  it.each(['99:99', '25:00', '12:60', '9', '', 'ab:cd'])(
    'rejects %p: keeps what was typed, shows the error, blocks Save and never touches the event',
    (typed) => {
      const onDateChange = jest.fn();
      const onSave = jest.fn();
      const tree = renderEditor(
        new Date(2026, 4, 3, 20, 51).toISOString(),
        onDateChange,
        'Launch party',
        onSave,
      );

      act(() => {
        findInput(tree).props.onChangeText(typed);
      });

      expect(onDateChange).not.toHaveBeenCalled();
      expect(findInput(tree).props.value).toBe(typed);
      expect(
        tree.root.findAll(
          (n) => n.props.testID === 'eventEditorTimeError' && typeof n.type === 'string',
        ),
      ).toHaveLength(1);
      const save = headerSave();
      expect(save.disabled).toBe(true);
      // Even a press that slips past `disabled` must not close the editor.
      save.onPress();
      expect(onSave).not.toHaveBeenCalled();

      act(() => tree.unmount());
    },
  );

  it('saves again once the time is corrected', () => {
    const onSave = jest.fn();
    const tree = renderEditor(
      new Date(2026, 4, 3, 20, 51).toISOString(),
      noop,
      'Launch party',
      onSave,
    );

    act(() => {
      findInput(tree).props.onChangeText('99:99');
    });
    act(() => {
      findInput(tree).props.onChangeText('7:05');
    });

    expect(
      tree.root.findAll(
        (n) => n.props.testID === 'eventEditorTimeError' && typeof n.type === 'string',
      ),
    ).toHaveLength(0);
    const save = headerSave();
    expect(save.disabled).toBe(false);
    save.onPress();
    expect(onSave).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
  });
});

describe('EventEditor surface', () => {
  beforeEach(() => {
    mockDialogProps.length = 0;
  });

  it("renders through bloom's Dialog, with no RN Modal anywhere", () => {
    const tree = renderEditor(new Date(2026, 4, 3, 18, 45).toISOString(), () => {});

    expect(tree.root.findAllByProps({ testID: 'bloomDialog' }).length).toBeGreaterThan(0);
    // The direct guard. A hand-rolled `<Modal>` shell opens its own native
    // window, which sits outside bloom's surface ordering — the layering bug
    // this migration exists to remove — so its absence is asserted, not implied
    // by the Dialog merely also being present.
    expect(tree.root.findAllByType(Modal)).toHaveLength(0);

    act(() => tree.unmount());
  });

  it('gives the Dialog the sheet-to-card placement and its own header, not a hand-built bar', () => {
    const tree = renderEditor(new Date(2026, 4, 3, 18, 45).toISOString(), () => {});

    const props = mockDialogProps.at(-1);
    expect(props?.placement).toEqual({ base: 'bottom', md: 'center' });
    expect(props?.open).toBe(true);
    // An editor is a writing surface, not a confirm box: it must not be left on
    // the centered-card default at phone width.
    expect(props?.maxHeightRatio).toBe(0.92);
    const header = props?.header as { title?: string; right?: unknown } | undefined;
    expect(header?.title).toBe('Create event');
    expect(header?.right).toBeTruthy();

    act(() => tree.unmount());
  });

  it('closes through the Dialog rather than a bespoke affordance', () => {
    const onClose = jest.fn();
    let tree: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      tree = TestRenderer.create(
        <BloomThemeProvider fonts={false}>
          <EventEditor
            visible
            name="Launch party"
            date={new Date(2026, 4, 3, 18, 45).toISOString()}
            location=""
            description=""
            onNameChange={noop}
            onDateChange={noop}
            onLocationChange={noop}
            onDescriptionChange={noop}
            onSave={noop}
            onClose={onClose}
          />
        </BloomThemeProvider>,
      );
    });

    const props = mockDialogProps.at(-1);
    act(() => {
      (props?.onClose as () => void)();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => tree?.unmount());
  });

  it('keeps the draft across an open, close and reopen', () => {
    const onNameChange = jest.fn();
    let tree: TestRenderer.ReactTestRenderer | undefined;

    const render = (visible: boolean) => (
      <EventEditor
        visible={visible}
        name="Launch party"
        date={new Date(2026, 4, 3, 18, 45).toISOString()}
        location="Berlin"
        description="Bring cake"
        onNameChange={onNameChange}
        onDateChange={noop}
        onLocationChange={noop}
        onDescriptionChange={noop}
        onSave={noop}
        onClose={noop}
      />
    );

    act(() => {
      tree = TestRenderer.create(render(true));
    });
    act(() => {
      tree?.update(render(false));
    });
    act(() => {
      tree?.update(render(true));
    });

    // The composer owns every field, so the reopened surface shows what was
    // typed. A migration that moved any of them into local state would show an
    // empty form on the second open — and this is the assertion that catches it.
    if (!tree) throw new Error('EventEditor failed to re-render');
    const values = tree.root
      // A language field is bound through Bloom's `onValueChange`, a TS one through `onChangeText`.
      .findAll(
        (node) =>
          node.props.value !== undefined &&
          (node.props.onValueChange ?? node.props.onChangeText) !== undefined,
      )
      .map((node) => node.props.value);
    expect(values).toEqual(expect.arrayContaining(['Launch party', 'Berlin', 'Bring cake']));

    act(() => tree?.unmount());
  });
});

describe('EventEditor name requirement', () => {
  // The Save button is handed to the Dialog header, so the recorded props are
  // where it lives.
  const lastHeaderAction = headerSave;

  it('keeps Save disabled and says why while the event has no name', () => {
    const tree = renderEditor(new Date(2026, 4, 3).toISOString(), noop, '   ');
    expect(lastHeaderAction().disabled).toBe(true);
    expect(
      tree.root.findAll(
        (n) => n.props.testID === 'eventEditorNameHint' && typeof n.type === 'string',
      ),
    ).toHaveLength(1);
    act(() => tree.unmount());
  });

  it('enables Save and drops the hint once the event is named', () => {
    const tree = renderEditor(new Date(2026, 4, 3).toISOString(), noop, 'Launch party');
    expect(lastHeaderAction().disabled).toBe(false);
    expect(
      tree.root.findAll(
        (n) => n.props.testID === 'eventEditorNameHint' && typeof n.type === 'string',
      ),
    ).toHaveLength(0);
    act(() => tree.unmount());
  });
});

it.each(['0', '-1', '2.5', '1000001'])('refuses invalid optional capacity %s', (capacity) => {
  const save = jest.fn();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <EventEditor
          visible
          name="Meeting"
          date={new Date(Date.now() + 86400000).toISOString()}
          location=""
          description=""
          capacity={capacity}
          onCapacityChange={() => {}}
          onNameChange={() => {}}
          onDateChange={() => {}}
          onLocationChange={() => {}}
          onDescriptionChange={() => {}}
          onSave={save}
          onClose={() => {}}
        />
      </BloomThemeProvider>,
    );
  });
  const header = headerSave();
  expect(header.disabled).toBe(true);
  act(() => header.onPress());
  expect(save).not.toHaveBeenCalled();
  act(() => tree.unmount());
});
