import { LazyOperatedAccountSettingsScreen } from '@/components/sharedRouteScreens';
import { useRoutedProfileUsername } from '@/components/Profile/hooks/useRoutedProfileUsername';
import { CommunitiesPreviewGate } from '@/hooks/useCommunitiesPreview';

function CommunitySettingsScreen() {
  const handle = useRoutedProfileUsername();
  return <LazyOperatedAccountSettingsScreen handle={handle} />;
}

export default function CommunitySettingsRoute() {
  return (
    <CommunitiesPreviewGate>
      <CommunitySettingsScreen />
    </CommunitiesPreviewGate>
  );
}
