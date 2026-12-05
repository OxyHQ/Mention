import TestRenderer, { type ReactTestRenderer } from 'react-test-renderer';

/**
 * The fediverse explainer's host. AppProviders mounts it on every page, so it holds
 * only the request store; the explainer itself loads through the host's one
 * `import()` with the first request, which keeps it out of the web boot chunk.
 * The explainer is stubbed here: this pins when it loads and that a failed load is
 * retried. The host keeps a loaded explainer for the rest of the file, so the
 * tests run in order: nothing loaded, a failed load, then the loaded explainer.
 */
const mockContentLoads = jest.fn();
let mockFailNextLoad = false;
jest.mock('../FediverseInfoDialogContent', () => {
  mockContentLoads();
  if (mockFailNextLoad) {
    mockFailNextLoad = false;
    throw new Error('chunk failed to load');
  }
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FediverseInfoDialogContent: ({
      options,
      onClose,
    }: {
      options: { showEnableCta?: boolean };
      onClose: () => void;
    }) => (
      <Text onPress={onClose}>{options.showEnableCta ? 'explainer with cta' : 'explainer'}</Text>
    ),
  };
});

import { FediverseInfoDialogProvider, showFediverseInfo } from '../FediverseInfoDialog';

function mount(): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(<FediverseInfoDialogProvider />);
  });
  return renderer;
}

describe('the fediverse explainer host', () => {
  it('renders nothing and loads no explainer until asked', () => {
    const renderer = mount();

    expect(renderer.toJSON()).toBeNull();
    expect(mockContentLoads).not.toHaveBeenCalled();
    renderer.unmount();
  });

  it('opens nothing when the explainer fails to load, and loads it again on the next request', async () => {
    const renderer = mount();
    mockFailNextLoad = true;

    await TestRenderer.act(async () => {
      showFediverseInfo();
    });
    expect(mockContentLoads).toHaveBeenCalledTimes(1);
    expect(renderer.toJSON()).toBeNull();

    await TestRenderer.act(async () => {
      showFediverseInfo();
    });
    expect(mockContentLoads).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(renderer.toJSON())).toContain('"explainer"');
    renderer.unmount();
  });

  it('opens a loaded explainer at once with the request options, and closes it', () => {
    const renderer = mount();

    TestRenderer.act(() => {
      showFediverseInfo({ showEnableCta: true });
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('explainer with cta');
    expect(mockContentLoads).toHaveBeenCalledTimes(2);

    TestRenderer.act(() => {
      renderer.root.findByProps({ children: 'explainer with cta' }).props.onPress();
    });
    expect(renderer.toJSON()).toBeNull();
  });
});
