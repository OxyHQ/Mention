import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * Alia's sheet draws with the insights chunk's cards: nothing until the chunk arrives, then the
 * real card with the props it was handed; the chunk is asked for once, and again after a failure.
 */

const mockLoad = jest.fn();
jest.mock('./loadInsightsScreens', () => ({ loadInsightsScreens: () => mockLoad() }));

function card(name: string) {
  const Card = ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => {
    const React = require('react');
    return React.createElement(name, props, children);
  };
  Card.displayName = name;
  return Card;
}
const chunk = { LineChartCard: card('LineChartCard'), BarListCard: card('BarListCard') };

function render(element: React.ReactElement) {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  return renderer as TestRenderer.ReactTestRenderer;
}
const named = (renderer: TestRenderer.ReactTestRenderer, name: string) =>
  renderer.root.findAll((node) => (node.type as unknown) === name);

// One module for the whole file, as in the app: the first test finds nothing loaded yet.
const { insightsChartCards } = require('./insightsChartCards');
const { LineChartCard, BarListCard } = insightsChartCards;

describe('insightsChartCards', () => {
  it('asks for the insights chunk again after it failed to load', async () => {
    mockLoad.mockRejectedValueOnce(new Error('offline'));
    const failed = render(<LineChartCard title="Price" data={[]} />);
    await act(async () => undefined);
    expect(failed.toJSON()).toBeNull();
    expect(mockLoad).toHaveBeenCalledTimes(1);
  });

  it('draws nothing until the chunk arrives, then the real card with its props, loading it once', async () => {
    let arrive: (module: typeof chunk) => void = () => undefined;
    mockLoad.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));

    const renderer = render(
      <>
        <LineChartCard title="Price" data={[]} />
        <BarListCard title="Split" items={[]} />
      </>,
    );
    expect(renderer.toJSON()).toBeNull();

    await act(async () => arrive(chunk));
    expect(named(renderer, 'LineChartCard')[0]?.props.title).toBe('Price');
    expect(named(renderer, 'BarListCard')[0]?.props.title).toBe('Split');
    expect(mockLoad).toHaveBeenCalledTimes(2);

    // Once arrived, a card draws at once, with no further load.
    const again = render(<LineChartCard title="Again" data={[]} />);
    expect(named(again, 'LineChartCard')).toHaveLength(1);
    expect(mockLoad).toHaveBeenCalledTimes(2);
  });
});
