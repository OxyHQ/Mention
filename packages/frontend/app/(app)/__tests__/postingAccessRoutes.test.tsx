import TestRenderer, { act } from 'react-test-renderer';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { PostingRestricted } from '@/components/Trust/PostingRestricted';
import CameraPageWeb from '@/components/Camera/CameraPage.web';
import CameraTab from '../(tabs)/camera';
import VideoUploadRoute from '../video-upload';

const mockOpen = jest.fn();
const mockCreate = jest.fn();
const mockCapture = jest.fn();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer' },
    canUsePrivateApi: true,
    oxyServices: { http: { getSessionEpoch: () => 1 } },
  }),
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({}), Redirect: 'Redirect' }));
jest.mock('@/components/Trust/PostingRestricted', () => ({ PostingRestricted: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/field', () => ({ Field: 'Field' }));
jest.mock('@oxy.so/bloom/screen', () => ({ Screen: 'Screen' }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => null }));
jest.mock('@oxy.so/bloom/select', () => ({ SelectField: 'SelectField' }));
jest.mock('@oxy.so/bloom/stat-bar', () => ({ Meter: 'Meter' }));
jest.mock('@oxy.so/bloom/switch', () => ({ Switch: 'Switch' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextFieldInput: 'TextFieldInput' }));
jest.mock('@oxy.so/bloom/textarea', () => ({ Textarea: 'Textarea' }));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: 'Text' }));
jest.mock('expo-router', () => ({ usePreventRemove: () => jest.fn() }));
jest.mock('@/components/Compose/ReplySettingsMenu', () => ({ ReplySettingsMenu: 'Menu' }));
jest.mock('@/hooks/useScheduleManager', () => ({ useScheduleManager: () => ({}) }));
jest.mock('@/lib/queryClient', () => ({ queryClient: {} }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('@oxy.so/bloom/tab-pager', () => ({ useTabPager: jest.fn() }));
jest.mock('@oxy.so/bloom/theme', () => ({ BloomColorScope: 'Theme' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/hooks/useMediaPicker', () => ({
  useMediaPicker: () => ({ openMediaPicker: mockOpen }),
}));
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => ({ ready: true }) }));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: () => mockCreate }));
jest.mock('@/utils/apiError', () => ({ normalizeApiError: jest.fn() }));
jest.mock('@/utils/postBuilder', () => ({ buildCapturePost: jest.fn() }));
jest.mock('@/utils/pendingShareMedia', () => ({ setPendingShareMedia: jest.fn() }));
jest.mock('@/hooks/usePublicationContinuation', () => ({ usePublicationContinuation: () => ({}) }));
jest.mock('@/components/Camera/CameraCapture', () => ({ CameraCapture: mockCapture }));
jest.mock('@/components/Camera/CaptureReview', () => ({ CaptureReview: () => null }));
jest.mock('@/components/Camera/useCaptureUpload', () => ({ useCaptureUpload: () => ({}) }));

it('guards direct upload and camera links before accessing a sensor, selecting media or redirecting', () => {
  const routes = (canPost: boolean) => (
    <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
      <VideoUploadRoute />
      <CameraPageWeb />
      {!canPost && <CameraTab />}
    </PostingAccessContext.Provider>
  );
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(routes(false));
  });
  expect(tree.root.findAllByType(PostingRestricted)).toHaveLength(3);
  expect(
    tree.root.findAll((node) => String(node.type) === 'Button' || String(node.type) === 'Redirect'),
  ).toHaveLength(0);
  expect(mockCapture).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
  act(() => tree.update(routes(true)));
  expect(tree.root.findAllByType(PostingRestricted)).toHaveLength(0);
  expect(tree.root.find((node) => String(node.type) === 'Redirect').props.href).toBe('/write');
  const buttons = tree.root.findAll((node) => String(node.type) === 'Button');
  expect(buttons.map((node) => node.props.children)).toEqual([
    'videos.chooseFile',
    'videos.publish',
  ]);
  expect(buttons[1].props.disabled).toBe(true);
  act(() => tree.unmount());
});
