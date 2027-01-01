import { showChannelInfo } from '@/components/Channels/ChannelInfoDialog';
import { showFediverseInfo } from '@/components/Fediverse/FediverseInfoDialog';
import UserName from '@/components/UserName';
import type { ProfileData } from '@/hooks/useProfileData';
import type { UserNameProps } from './types';

interface Props {
  profile: Pick<ProfileData, 'design' | 'username' | 'trustScore' | 'id' | 'isFederated' | 'kind'>;
  publication: boolean;
  handleTrailing?: UserNameProps['handleTrailing'];
}

/** Only the account's own page lets a reader press its account markers. */
export function ProfileName({ profile, publication, handleTrailing }: Props) {
  return (
    <UserName
      name={profile.design.displayName}
      handle={profile.username}
      trustScore={profile.trustScore}
      accountId={profile.id}
      isFederated={profile.isFederated}
      kind={profile.kind}
      onExplainNetwork={showFediverseInfo}
      onExplainChannel={profile.kind === 'channel' ? showChannelInfo : undefined}
      align={publication ? 'center' : 'start'}
      copyableHandle
      asHeading
      variant="default"
      style={{
        name: {
          fontSize: 24,
          fontWeight: 'bold',
          marginTop: publication ? 12 : 10,
          marginBottom: 4,
        },
        handle: { fontSize: 15, marginBottom: publication ? 4 : 12 },
      }}
      handleTrailing={handleTrailing}
    />
  );
}
