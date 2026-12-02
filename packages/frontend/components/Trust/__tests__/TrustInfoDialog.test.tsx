import type React from 'react';
import { Button } from '@oxy.so/bloom/button';
import TestRenderer, { type ReactTestRenderer } from 'react-test-renderer';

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

const mockTranslate = jest.fn((key: string, values?: { score?: number }) => {
  const catalog: Record<string, unknown> = require('@/locales/en.json');
  const resolved = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      catalog,
    );
  if (typeof resolved !== 'string') return `MISSING_I18N_KEY:${key}`;
  return values?.score === undefined
    ? resolved
    : resolved.replace('{{score}}', String(values.score));
});

jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { text: '#000', textSecondary: '#666', primary: '#7c3aed' } }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockTranslate, i18n: { language: 'en' } }),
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
jest.mock('@/components/AccountBadge', () => ({ AccountTrustBadge: () => null }));
// The step artwork is lazy JSON; it is not what these tests are about.
jest.mock('@/assets/illustrations/ThemedIllustration', () => ({
  IllustrationSlot: () => null,
  lazyIllustration: () => () => null,
}));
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
    useDialogFrame: () => {},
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

/**
 * The explainer is its own module, loaded through the host's one `import()` with
 * the first request, so it stays out of the web boot chunk. This counts the loads
 * and can fail the next one. The host keeps a loaded explainer for the rest of the
 * file, so the tests below run in order: nothing loaded, a failed load, then the
 * loaded explainer.
 */
const mockContentLoads = jest.fn();
let mockFailNextLoad = false;
jest.mock('../TrustInfoDialogContent', () => {
  mockContentLoads();
  if (mockFailNextLoad) {
    mockFailNextLoad = false;
    throw new Error('chunk failed to load');
  }
  return jest.requireActual('../TrustInfoDialogContent');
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
  it('renders nothing, translates nothing and loads no explainer until asked', () => {
    mockTranslate.mockClear();
    const renderer = mount();

    expect(renderer.toJSON()).toBeNull();
    expect(mockTranslate).not.toHaveBeenCalled();
    expect(mockContentLoads).not.toHaveBeenCalled();
  });

  it('opens nothing when the explainer fails to load, and loads it again on the next request', async () => {
    const renderer = mount();
    mockFailNextLoad = true;

    await TestRenderer.act(async () => {
      showTrustInfo();
    });
    expect(mockContentLoads).toHaveBeenCalledTimes(1);
    expect(renderer.toJSON()).toBeNull();

    await TestRenderer.act(async () => {
      showTrustInfo();
    });
    expect(mockContentLoads).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(renderer.toJSON())).toContain(COPY.meaning);
    renderer.unmount();
  });

  it('navigates the explanation, shows the account score and earning rules, and resets on reopen', () => {
    const renderer = mount();

    const press = (label: string) => {
      const button = renderer.root
        .findAllByType(Button)
        .find((node) => node.props.children === label);
      expect(button).toBeDefined();
      TestRenderer.act(() => button?.props.onPress());
    };
    const content = () => JSON.stringify(renderer.toJSON());

    TestRenderer.act(() => {
      showTrustInfo({ score: 30 });
    });

    expect(content()).toContain(COPY.meaning);
    expect(content()).not.toContain(COPY.scale);
    press(enStrings.welcome.next);

    expect(content()).toContain(COPY.thisAccount.replace('{{score}}', '30'));
    expect(content()).toContain(COPY.noBadge);
    press(enStrings.common.back);
    expect(content()).toContain(COPY.meaning);
    press(enStrings.welcome.next);
    press(enStrings.welcome.next);

    expect(content()).toContain('Became a verified real person');
    expect(content()).toContain('+10');
    expect(content()).not.toContain('Vouched for a fake');
    press(COPY.done);
    expect(renderer.toJSON()).toBeNull();

    TestRenderer.act(() => {
      showTrustInfo();
    });
    expect(content()).toContain(COPY.meaning);
    press(enStrings.common.cancel);
    expect(renderer.toJSON()).toBeNull();
  });
});
