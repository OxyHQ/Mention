import TestRenderer, { act } from 'react-test-renderer';
import { StatItem, StatsRow } from '../StatsRow';

jest.mock('@/lib/navigation/router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

function render(element: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(element);
  });
  return renderer;
}

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');

describe('StatItem', () => {
  it('shows the label above the value', () => {
    const renderer = render(<StatItem label="Example stat" value="1.2K" />);
    expect(texts(renderer)).toEqual(['Example stat', '1.2K']);
  });

  it('is plain text when it has nothing to open', () => {
    const renderer = render(<StatItem label="Example stat" value="1" />);
    expect(renderer.root.findAllByProps({ accessibilityRole: 'link' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
  });

  it('is a button with a press handler', () => {
    const onPress = jest.fn();
    const renderer = render(<StatItem label="Example stat" value="1" onPress={onPress} />);
    const [button] = renderer.root.findAllByProps({ accessibilityRole: 'button' });
    act(() => button?.props.onPress());
    expect(onPress).toHaveBeenCalled();
  });

  it('is a link with a destination', () => {
    const renderer = render(<StatItem label="Example stat" value="1" href="/example" />);
    expect(renderer.root.findAllByProps({ accessibilityRole: 'link' }).length).toBeGreaterThan(0);
  });
});

describe('StatsRow', () => {
  it('lays its stats out in one wrapping row', () => {
    const renderer = render(
      <StatsRow testID="example-row">
        <StatItem label="A" value="1" />
        <StatItem label="B" value="2" />
      </StatsRow>,
    );
    expect(renderer.root.findAllByProps({ testID: 'example-row' }).length).toBeGreaterThan(0);
    expect(texts(renderer)).toEqual(['A', '1', 'B', '2']);
  });
});
