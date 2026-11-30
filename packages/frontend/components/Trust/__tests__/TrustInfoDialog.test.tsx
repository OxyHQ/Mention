import type React from 'react';
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The trust badge explainer, and the one property that fails catastrophically and
 * silently: the host is mounted at app BOOT, so it must render nothing — and in
 * particular must not reach `useTranslation` — until something asks for it.
 * Under react-i18next's default `useSuspense: true` that hook throws a promise
 * while i18n is initializing, which discards the root render, so the init effect
 * never commits and the app deadlocks on a blank screen with no console output.
 * This app has shipped that exact white screen before.
 *
 * A test cannot see a deadlock, so it is pinned from the observable side: the
 * translator is a spy, and mounting the host must not call it. Mutating the host
 * to render its content unconditionally turns that assertion red.
 */

const mockTranslate = jest.fn((key: string) => {
  const catalog: Record<string, unknown> = require('@/locales/en.json');
  const resolved = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      catalog,
    );
  return typeof resolved === 'string' ? resolved : `MISSING_I18N_KEY:${key}`;
});

jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { text: '#000', textSecondary: '#666', primary: '#7c3aed' } }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => mockTranslate(key), i18n: { language: 'en' } }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: [
      {
        actionType: 'personhood_verified',
        points: 10,
        category: 'trust',
        description: 'Became a verified real person',
      },
      {
        actionType: 'vouch_slashed',
        points: -20,
        category: 'penalty',
        description: 'Vouched for a fake',
      },
    ],
  }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ oxyServices: { reputation: { rules: jest.fn() } } }),
}));
jest.mock('@oxy.so/core', () => ({ reputationCategoryLabel: (_l: string, id: string) => id }));
jest.mock('@oxy.so/bloom/trust-badge', () => ({ TrustBadge: () => null }));
jest.mock('@oxy.so/bloom/typography', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Text };
});

/**
 * Both aliases carry a `Mock` prefix because a `jest.mock` factory may not
 * reference an out-of-scope name — and babel's hoist guard applies that to a
 * TYPE annotation too, so a plainly-named `Control` fails the suite at load with
 * "Invalid variable access", not at a line anyone would suspect. The prefix is
 * the documented escape hatch and is case-insensitive.
 */
type MockDialogControl = { open: () => void; close: () => void };
type MockNode = React.ReactNode;

/**
 * Bloom's `Dialog` reduced to the contract this component actually uses: it
 * renders its children, and `control.close()` reaches the `onClose` the caller
 * passed. Registration happens in an effect, which is also what makes the
 * component's own "open on mount" assumption meaningful here.
 */
jest.mock('@oxy.so/bloom/dialog', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const closers = new Map<MockDialogControl, () => void>();

  return {
    __esModule: true,
    useDialogControl: (): MockDialogControl =>
      ReactActual.useMemo<MockDialogControl>(() => {
        const control: MockDialogControl = {
          open: () => {},
          close: () => closers.get(control)?.(),
        };
        return control;
      }, []),
    Dialog: ({
      control,
      onClose,
      children,
    }: {
      control: MockDialogControl;
      onClose: () => void;
      children: MockNode;
    }) => {
      ReactActual.useEffect(() => {
        closers.set(control, onClose);
        return () => {
          closers.delete(control);
        };
      }, [control, onClose]);
      return children;
    },
  };
});

jest.mock('@oxy.so/bloom/button', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Button: ({ children, onPress }: { children: MockNode; onPress: () => void }) =>
      ReactActual.createElement(
        Pressable,
        { onPress, accessibilityRole: 'button' },
        ReactActual.createElement(Text, null, children),
      ),
  };
});

import { TrustInfoDialogProvider, showTrustInfo } from '../TrustInfoDialog';
import enStrings from '@/locales/en.json';

const COPY = enStrings.trust.explainer;

function mount(): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(<TrustInfoDialogProvider />);
  });
  return renderer;
}

describe('the trust explainer host', () => {
  it('renders nothing and translates nothing until asked', () => {
    mockTranslate.mockClear();
    const renderer = mount();

    expect(renderer.toJSON()).toBeNull();
    expect(mockTranslate).not.toHaveBeenCalled();
  });

  it('opens with the explanation, the level asked about and the earning rules, and closes', () => {
    const renderer = mount();

    TestRenderer.act(() => {
      showTrustInfo({ level: 3 });
    });

    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain(COPY.meaning);
    expect(text).toContain(COPY.noBadge);
    expect(text).toContain('Became a verified real person');
    expect(text).toContain('+10');
    // A penalty is not something that earns reputation.
    expect(text).not.toContain('Vouched for a fake');

    const done = renderer.root.findAll((node) => typeof node.props?.onPress === 'function', {
      deep: true,
    })[0];
    TestRenderer.act(() => {
      done.props.onPress();
    });
    expect(renderer.toJSON()).toBeNull();
  });
});
