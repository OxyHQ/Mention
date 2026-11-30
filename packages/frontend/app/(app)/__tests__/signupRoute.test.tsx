import TestRenderer, { act } from 'react-test-renderer';

const mockParams = { utm_source: 'ads', fbclid: 'click', lang: 'es', ref: 'landing' };

jest.mock('@/lib/navigation/router', () => ({
  Redirect: 'Redirect',
  useLocalSearchParams: () => mockParams,
}));

import SignupRedirect from '../signup';

it('redirects legacy signup links to Home with their campaign query', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SignupRedirect />);
  });
  expect(tree.toJSON()).toMatchObject({
    type: 'Redirect',
    props: { href: '/?fbclid=click&lang=es&utm_source=ads' },
    children: null,
  });
});
