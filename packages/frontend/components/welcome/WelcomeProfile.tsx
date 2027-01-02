import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { Card } from '@oxy.so/bloom/card';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { RiCameraLine } from '@oxy.so/bloom/icons/RiCameraLine';
import { RiPencilLine } from '@oxy.so/bloom/icons/RiPencilLine';
import { RiUserLine } from '@oxy.so/bloom/icons/RiUserLine';
import { PressableScale } from '@oxy.so/bloom/pressable-scale';
import { useTheme } from '@oxy.so/bloom/theme';
import { Muted, Text } from '@oxy.so/bloom/typography';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { currentAccountId } from '@/lib/accountScope';

export function WelcomeProfile({ preview }: { preview: boolean }) {
  const { user, canUsePrivateApi, openAvatarPicker, showBottomSheet } = useAuth();
  const { t } = useTranslation();
  const { colors } = useTheme();
  if (!user) return null;
  const displayName = user.name?.displayName?.trim();
  const handle = user.username ? `@${user.username}` : '';
  const bio = user.bio?.trim();
  const missing = t('settings.editProfile.notSet');
  const photo = t('settings.profile.photo');
  const editable = !preview && canUsePrivateApi;
  function edit(fieldType: 'avatar' | 'displayName' | 'bio') {
    if (!editable || currentAccountId() !== user?.id) return;
    if (fieldType === 'avatar') void openAvatarPicker();
    else showBottomSheet?.({ screen: 'EditProfileField', props: { fieldType } });
  }
  const icon = { width: 20, height: 20, fill: colors.primary };
  return (
    <View style={{ gap: 20, paddingHorizontal: 16, paddingTop: 12 }}>
      <Card clipContent contentStyle={{ alignItems: 'center', padding: 24, gap: 12 }}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={photo}
          disabled={!editable}
          onPress={() => edit('avatar')}
        >
          <AccountAvatar
            size={88}
            account={user}
            source={user.avatar}
            name={displayName || handle}
          />
        </PressableScale>
        <View style={{ alignItems: 'center', gap: 2 }}>
          <Text numberOfLines={1} variant="title-3-bold">
            {displayName || handle}
          </Text>
          {!!displayName && !!handle && <Muted numberOfLines={1}>{handle}</Muted>}
        </View>
        <Text
          numberOfLines={4}
          style={{ textAlign: 'center', color: bio ? colors.text : colors.textSecondary }}
        >
          {bio || t('welcome.profile.bioPlaceholder')}
        </Text>
      </Card>
      <GroupedSection separator="line" footer={t('welcome.profile.body')}>
        <GroupedSectionItem
          title={photo}
          description={user.avatar ? t('welcome.profile.photoSet') : missing}
          icon={<RiCameraLine {...icon} />}
          onPress={editable ? () => edit('avatar') : undefined}
        />
        <GroupedSectionItem
          title={t('settings.profile.name')}
          description={displayName || missing}
          icon={<RiUserLine {...icon} />}
          onPress={editable ? () => edit('displayName') : undefined}
        />
        <GroupedSectionItem
          title={t('settings.profile.bio')}
          description={bio || missing}
          icon={<RiPencilLine {...icon} />}
          onPress={editable ? () => edit('bio') : undefined}
        />
      </GroupedSection>
    </View>
  );
}
