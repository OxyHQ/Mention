import type { ReactElement, ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { StorefrontSettings } from '@/components/Commerce/LazyStorefrontSettings.web';
import { EventEditor } from '@/components/Compose/LazyEventEditor.web';
import { TopicPicker } from '@/components/interests/LazyTopicPicker.web';
import { ReportModal } from '@/components/report/LazyReportModal.web';
import { ProfileContent, ProfileTabs } from '@/components/Profile/LazyProfileTabs.web';

const mockLoad = jest.fn();
jest.mock('@/components/Commerce/StorefrontSettings', () => {
  mockLoad('store');
  return { StorefrontSettings: (props: object) => require('react').createElement('Store', props) };
});
jest.mock('@/components/Compose/EventEditor', () => {
  mockLoad('event');
  return { EventEditor: (props: object) => require('react').createElement('Event', props) };
});
jest.mock('@/components/interests/TopicPicker', () => {
  mockLoad('topics');
  return { TopicPicker: (props: object) => require('react').createElement('Topics', props) };
});
jest.mock('@/components/report/ReportModal', () => {
  mockLoad('report');
  return { ReportModal: (props: object) => require('react').createElement('Report', props) };
});
jest.mock('@/components/Profile/ProfileTabs', () => {
  mockLoad('tabs');
  return { ProfileTabs: (props: object) => require('react').createElement('Tabs', props) };
});
jest.mock('@/components/Profile/ProfileContent', () => ({
  ProfileContent: (props: object) => require('react').createElement('ProfileContent', props),
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({
  FormSkeleton: 'FormSkeleton',
  SettingsSkeleton: 'SettingsSkeleton',
  FeedSkeleton: 'FeedSkeleton',
  MediaGridSkeleton: 'MediaGridSkeleton',
  ListSkeleton: 'ListSkeleton',
}));
jest.mock('@oxy.so/bloom/dialog', () => ({
  Dialog: ({ children, onClose }: { children: ReactNode; onClose: () => void }) =>
    require('react').createElement('Dialog', { onClose }, children),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let renderer: TestRenderer.ReactTestRenderer | undefined;
function draw(element: ReactElement) {
  act(() => {
    if (renderer) renderer.update(element);
    else renderer = TestRenderer.create(element);
  });
}
const all = (type: string) => renderer?.root.findAll((node) => String(node.type) === type) ?? [];

beforeEach(() => {
  mockLoad.mockClear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

it('does not load closed event editors or reports and preserves draft callbacks and close behavior', async () => {
  const onClose = jest.fn();
  const onSave = jest.fn();
  const props = {
    onClose,
    onSave,
    capacity: '25',
    name: 'Show',
    date: '',
    description: '',
    location: '',
    onNameChange: jest.fn(),
    onDateChange: jest.fn(),
    onDescriptionChange: jest.fn(),
    onLocationChange: jest.fn(),
  };
  const onSubmit = jest.fn();
  draw(
    <>
      <EventEditor {...props} visible={false} />
      <ReportModal visible={false} onClose={onClose} onSubmit={onSubmit} />
    </>,
  );
  await act(async () => {});
  expect(mockLoad).not.toHaveBeenCalled();
  draw(<EventEditor {...props} visible />);
  act(() => all('Dialog')[0].props.onClose());
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => {});
  expect(mockLoad.mock.calls).toEqual([['event']]);
  expect(all('Event')[0].props).toMatchObject({ capacity: '25', name: 'Show', onSave });
  draw(<EventEditor {...props} visible={false} />);
  expect(all('Event')[0].props.visible).toBe(false);
  draw(<ReportModal visible onClose={onClose} onSubmit={onSubmit} />);
  expect(all('FormSkeleton')).toHaveLength(1);
  await act(async () => {});
  expect(mockLoad.mock.calls).toEqual([['event'], ['report']]);
  expect(all('Report')[0].props).toMatchObject({ visible: true, onSubmit });
});

it('opens each settings surface separately and forwards its current query or account', async () => {
  draw(<TopicPicker query="hello" />);
  expect(all('SettingsSkeleton')).toHaveLength(1);
  await act(async () => {});
  expect(mockLoad.mock.calls).toEqual([['topics']]);
  expect(all('Topics')[0].props.query).toBe('hello');
  draw(<StorefrontSettings accountId="owner" />);
  expect(all('SettingsSkeleton')).toHaveLength(1);
  await act(async () => {});
  expect(mockLoad.mock.calls).toEqual([['topics'], ['store']]);
  expect(all('Store')[0].props.accountId).toBe('owner');
});

it('loads one profile tab chunk alongside the profile query and reuses it across tabs', async () => {
  const viewer = { isOwnProfile: true, isPrivate: false };
  draw(<ProfileTabs {...viewer} tab="posts" />);
  expect(renderer?.toJSON()).toBeNull();
  draw(<ProfileTabs {...viewer} profileId="viewer" tab="posts" />);
  expect(all('FeedSkeleton')).toHaveLength(1);
  draw(<ProfileTabs {...viewer} profileId="viewer" tab="media" />);
  expect(all('MediaGridSkeleton')).toHaveLength(1);
  draw(<ProfileTabs {...viewer} profileId="viewer" tab="lists" />);
  expect(all('ListSkeleton')).toHaveLength(1);
  await act(async () => {});
  expect(all('Tabs')[0].props).toMatchObject({ profileId: 'viewer', tab: 'lists' });
  draw(<ProfileTabs {...viewer} profileId="viewer" tab="posts" laneId="articles" />);
  expect(all('Tabs')[0].props.laneId).toBe('articles');
  const profileData = {
    id: 'viewer',
    username: 'viewer',
    name: { displayName: 'Viewer' },
    design: { displayName: 'Viewer' },
  };
  // A second lazy boundary for this slot used to show the tabs first and
  // then move them down. The summary is available in this same commit.
  draw(
    <ProfileContent
      {...viewer}
      identity={null}
      profileData={profileData}
      profileHandle="viewer"
      followingCount={5}
      followerCount={4}
      showReplies
      aboutHref={null}
      followingHref={null}
      followersHref={null}
      onPostsPress={jest.fn()}
      onRepostsPress={jest.fn()}
      onRepliesPress={jest.fn()}
    />,
  );
  expect(all('ProfileContent')[0].props.profileHandle).toBe('viewer');
  expect(mockLoad.mock.calls).toEqual([['tabs']]);
});
