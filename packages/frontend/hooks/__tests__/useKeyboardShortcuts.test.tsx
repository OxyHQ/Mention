import TestRenderer, { act } from 'react-test-renderer';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { useKeyboardShortcuts } from '../useKeyboardShortcuts';

const mockPush = jest.fn();
const mockSignIn = jest.fn().mockResolvedValue(undefined);
let mockSignedIn = true;
jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: null, canUsePrivateApi: mockSignedIn, signIn: mockSignIn }),
}));
jest.mock('@oxy.so/core', () => ({ getNormalizedUserHandle: () => null }));
jest.mock('@/utils/focusAdjacentPost', () => ({ focusAdjacentPost: () => false }));

function Probe() {
  useKeyboardShortcuts();
  return null;
}

it('blocks both creation shortcuts during a restriction while g+n still opens Activity', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const listeners = new Set<(event: Partial<KeyboardEvent>) => void>();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      addEventListener: (_: string, fn: (event: Partial<KeyboardEvent>) => void) =>
        listeners.add(fn),
      removeEventListener: (_: string, fn: (event: Partial<KeyboardEvent>) => void) =>
        listeners.delete(fn),
    },
  });
  const press = (key: string, ctrlKey = false) => {
    for (const fn of listeners) fn({ key, ctrlKey, preventDefault: jest.fn() });
  };
  const probe = (canPost: boolean) => (
    <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
      <Probe />
    </PostingAccessContext.Provider>
  );
  let tree!: TestRenderer.ReactTestRenderer;
  try {
    act(() => {
      tree = TestRenderer.create(probe(false));
    });
    press('n');
    press('n', true);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockSignIn).not.toHaveBeenCalled();
    press('g');
    press('n');
    expect(mockPush).toHaveBeenCalledWith('/activity');
    act(() => tree.update(probe(true)));
    press('n');
    expect(mockPush).toHaveBeenLastCalledWith('/compose');
    mockSignedIn = false;
    act(() => tree.update(probe(true)));
    press('n');
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(2);
  } finally {
    act(() => tree?.unmount());
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
  expect(listeners.size).toBe(0);
});
