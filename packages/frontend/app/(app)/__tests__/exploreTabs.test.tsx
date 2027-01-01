jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({
    header,
    children,
    bottomBar,
  }: {
    header?: React.ReactNode;
    children?: React.ReactNode;
    bottomBar?: React.ReactNode;
  }) => (
    <>
      {header}
      {children}
      {bottomBar}
    </>
  ),
}));
import TestRenderer, { act } from 'react-test-renderer';

const mockPush = jest.fn();
let mockPathname = '/explore';
type TabsProps = {
  value: string;
  onValueChange: (value: string) => void;
  pressOpenTab?: 'report' | 'reselect';
};

jest.mock('expo-router', () => ({
  useRouter: () => jest.requireMock('expo-router').router,
  router: { push: (href: string) => mockPush(href) },
  usePathname: () => mockPathname,
  useIsFocused: () => true,
  Slot: () => null,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/tabs', () => ({
  Tabs: () => null,
  TabsTrigger: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ isDark: false }) }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ tabs }: { tabs?: React.ReactNode }) => <>{tabs}</>,
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));

// The mocks above must be installed first.
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Tabs } from '@oxy.so/bloom/tabs';
import ExploreLayout from '../explore/_layout';

function renderAt(pathname: string): TabsProps {
  mockPathname = pathname;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ExploreLayout />);
  });
  // A native Feed may own the whole top inset. Siblings of Slot have no
  // clearance of their own, so the strip belongs in the measured header.
  const header = renderer.root.findByType(PageHeader);
  expect(renderer.root.findAllByType(Tabs)).toHaveLength(1);
  expect(header.props.presentation).toBe('bar');
  expect(header.props.tabs.type).toBe(Tabs);
  expect(header.props.accessory).toBeUndefined();
  const { value, onValueChange, pressOpenTab } = header.findByType(Tabs).props;
  return { value, onValueChange, pressOpenTab };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Explore tabs', () => {
  it('selects the tab whose route is the current page', () => {
    expect(renderAt('/explore').value).toBe('all');
    expect(renderAt('/explore/media').value).toBe('media');
    expect(renderAt('/explore/who-to-follow').value).toBe('people');
    expect(renderAt('/explore/who-to-follow/new').value).toBe('people');
  });

  it('pushes the route of any other tab', () => {
    renderAt('/explore').onValueChange('trending');
    expect(mockPush).toHaveBeenCalledWith('/explore/trending');
  });

  it('reselects the tab already open instead of pushing it again', () => {
    expect(renderAt('/explore/media').pressOpenTab).toBe('reselect');
  });
});
