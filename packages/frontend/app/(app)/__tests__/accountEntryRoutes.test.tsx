import TestRenderer, { act } from 'react-test-renderer';

let mockParams: Record<string, string | undefined> = {};
const mockReplace = jest.fn();
let mockAuth = { isAuthenticated: false, isAuthResolved: true };
const mockCreateAccount = jest.fn();
const mockSignInAccount = jest.fn();

jest.mock('@/lib/navigation/router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
}));
jest.mock('@/components/auth/useAccountEntry', () => ({
  useAccountEntry: () => ({
    createAccount: mockCreateAccount,
    signInAccount: mockSignInAccount,
  }),
}));

import SigninRoute from '../signin';
import SignupRoute from '../signup';

function render(element: React.ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  return tree;
}

beforeEach(() => {
  mockParams = {};
  mockAuth = { isAuthenticated: false, isAuthResolved: true };
  mockReplace.mockClear();
  mockCreateAccount.mockClear();
  mockSignInAccount.mockClear();
});

it('/signup opens the signup dialog over the page returnTo names', () => {
  mockParams = { returnTo: '/insights', utm_source: 'ads' };
  const tree = render(<SignupRoute />);
  expect(tree.toJSON()).toBeNull();
  expect(mockReplace).toHaveBeenCalledWith('/insights?utm_source=ads');
  expect(mockCreateAccount).toHaveBeenCalledTimes(1);
  expect(mockSignInAccount).not.toHaveBeenCalled();
});

it('/signin opens the sign-in dialog over Home when no page is named', () => {
  render(<SigninRoute />);
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(mockSignInAccount).toHaveBeenCalledTimes(1);
  expect(mockCreateAccount).not.toHaveBeenCalled();
});

it('keeps a legacy campaign signup link on Home with its query, now with the dialog', () => {
  mockParams = { utm_source: 'ads', fbclid: 'click', lang: 'es', ref: 'landing' };
  render(<SignupRoute />);
  expect(mockReplace).toHaveBeenCalledWith('/?fbclid=click&lang=es&utm_source=ads');
  expect(mockCreateAccount).toHaveBeenCalledTimes(1);
});

it('never sends the reader to another site', () => {
  mockParams = { returnTo: '//evil.example/x' };
  render(<SigninRoute />);
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('takes a signed-in reader to the page without opening the dialog', () => {
  mockAuth = { isAuthenticated: true, isAuthResolved: true };
  mockParams = { returnTo: '/insights' };
  render(<SigninRoute />);
  expect(mockReplace).toHaveBeenCalledWith('/insights');
  expect(mockSignInAccount).not.toHaveBeenCalled();
});

it('waits until the session is known, then acts once', () => {
  mockAuth = { isAuthenticated: false, isAuthResolved: false };
  const tree = render(<SignupRoute />);
  expect(mockReplace).not.toHaveBeenCalled();
  mockAuth = { isAuthenticated: false, isAuthResolved: true };
  act(() => tree.update(<SignupRoute />));
  act(() => tree.update(<SignupRoute />));
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockCreateAccount).toHaveBeenCalledTimes(1);
});
