import { lazy, Suspense, type ReactElement } from 'react';
import { toast } from '@oxy.so/bloom/toast';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { presentSheet } from '@/utils/sheet';
import { ReportModal } from '@/components/report/LazyReportModal';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { muteService } from '@/services/muteService';
import { refreshPrivacyLists } from '@/services/privacyService';
import { setPrivacyListMembership } from '@/hooks/usePrivacyControls';
import { reportService } from '@/services/reportService';
import { confirmDialog } from '@/utils/alerts';
import { OxyForbid } from '@oxy.so/bloom/icons/OxyForbid';
import { OxyListUnordered } from '@oxy.so/bloom/icons/OxyListUnordered';
import { RiMicOffLine } from '@oxy.so/bloom/icons/RiMicOffLine';
import { RiRocket2Line } from '@oxy.so/bloom/icons/RiRocket2Line';
import { RiSpamLine } from '@oxy.so/bloom/icons/RiSpamLine';
import { RiHand } from '@oxy.so/bloom/icons/RiHand';
import { RiArchiveLine } from '@oxy.so/bloom/icons/RiArchiveLine';
import { useRouter } from '@/lib/navigation/router';
import { currentAccountId } from '@/lib/accountScope';
import { viewerOwnsProfile } from './profileViewer';
import { usePoke } from './hooks/usePoke';
import type { ProfileData } from '@/hooks/useProfileData';

const AddToListSheet = lazy(() =>
  import('@/components/Lists/AddToListSheet').then(({ AddToListSheet }) => ({
    default: AddToListSheet,
  })),
);
const AddToStarterPackSheet = lazy(() =>
  import('@/components/AddToStarterPackSheet').then(({ AddToStarterPackSheet }) => ({
    default: AddToStarterPackSheet,
  })),
);

/** What the profile's "…" button needs: the menu's name and its groups, built on open. */
export interface ProfileMoreMenuProps {
  profileData: ProfileData | null;
  /** True for the viewer and accounts they can operate. */
  viewerOperatesAccount: boolean;
  /** The button that opens this menu. */
  children: ReactElement;
}

/** Curation belongs to the viewer. Interactions apply to other accounts only. */
export function ProfileMoreMenu({
  profileData,
  viewerOperatesAccount,
  children,
}: ProfileMoreMenuProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const { oxyServices, canUsePrivateApi, user } = useAuth();
  const router = useRouter();
  const own = viewerOwnsProfile(profileData, user?.id, !!profileData?.isFederated);

  const canPoke =
    !own &&
    canUsePrivateApi &&
    !viewerOperatesAccount &&
    !profileData?.isFederated &&
    profileData?.kind !== 'channel';
  const { poked, loading: pokeLoading, toggle: togglePoke } = usePoke(profileData?.id, !canPoke);
  if (!profileData || !canUsePrivateApi) return null;

  const displayUsername = profileData.username;

  const handleMute = async () => {
    const success = await muteService.muteUser(profileData.id, user?.id);
    if (success) {
      toast(
        t('profile.muted', {
          username: displayUsername,
          defaultValue: '@{{username}} has been muted',
        }),
        { type: 'success' },
      );
    } else {
      toast(t('profile.muteFailed', { defaultValue: 'Failed to mute user' }), { type: 'error' });
    }
  };

  const handleBlock = async () => {
    const confirmed = await confirmDialog({
      title: t('profile.blockUser', {
        username: displayUsername,
        defaultValue: 'Block @{{username}}',
      }),
      message: t('profile.blockConfirm', {
        username: displayUsername,
        defaultValue: `They won't be able to find your profile, posts, or mentions. They won't be notified that you blocked them.`,
      }),
      okText: t('profile.block', { defaultValue: 'Block' }),
      cancelText: t('common.cancel', { defaultValue: 'Cancel' }),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await oxyServices.privacy.block(profileData.id);
      // The block is written in Oxy; Mention caches the viewer's blocked list
      // per request window, so tell it to drop that entry or the feed keeps
      // showing the blocked account until the window expires. Best-effort —
      // the block itself has already succeeded.
      await refreshPrivacyLists();
      setPrivacyListMembership(user?.id, 'blocked', profileData.id, true);
      toast(
        t('profile.blocked', {
          username: displayUsername,
          defaultValue: '@{{username}} has been blocked',
        }),
        { type: 'success' },
      );
    } catch {
      toast(t('profile.blockFailed', { defaultValue: 'Failed to block user' }), {
        type: 'error',
      });
    }
  };

  const handleReport = () => {
    void presentSheet((surface) => (
      <ReportModal
        visible={true}
        onClose={() => surface.dismiss()}
        onSubmit={async (categories, details) => {
          const success = await reportService.reportUser(profileData.id, categories, details);
          if (success) {
            toast(
              t('report.thankYou', {
                defaultValue: 'Thank you for helping keep our community safe.',
              }),
              { type: 'success' },
            );
          } else {
            toast(t('report.failed', { defaultValue: 'Failed to submit report.' }), {
              type: 'error',
            });
          }
        }}
      />
    ));
  };

  const handleAddToList = () => {
    void presentSheet((surface) => (
      <Suspense fallback={<ListSkeleton count={3} />}>
        <AddToListSheet
          targetUserId={profileData.id}
          targetLabel={`@${displayUsername}`}
          onClose={() => surface.dismiss()}
        />
      </Suspense>
    ));
  };

  const handleAddToStarterPack = () => {
    void presentSheet((surface) => (
      <Suspense fallback={<ListSkeleton count={3} />}>
        <AddToStarterPackSheet
          targetUserId={profileData.id}
          targetLabel={`@${displayUsername}`}
          onClose={() => surface.dismiss()}
        />
      </Suspense>
    ));
  };

  const label = t('profile.moreOptions', {
    username: displayUsername,
    defaultValue: 'Options for @{{username}}',
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild label={label}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent label={label}>
        {own ? (
          <DropdownMenuItem
            leading={<RiArchiveLine width={22} height={22} fill={theme.colors.text} />}
            onPress={() => {
              if (currentAccountId() === profileData.id) router.push('/stories/archive');
            }}
          >
            {t('profile.actions.storyArchive')}
          </DropdownMenuItem>
        ) : (
          <>
            {canPoke && (
              <DropdownMenuItem
                leading={<RiHand width={22} height={22} fill={theme.colors.text} />}
                disabled={pokeLoading}
                onPress={togglePoke}
              >
                {poked ? t('poke.undoAction') : t('poke.action')}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              leading={<OxyListUnordered width={22} height={22} fill={theme.colors.text} />}
              onPress={handleAddToList}
            >
              {t('lists.addTo.menuItem', { defaultValue: 'Add/remove from lists' })}
            </DropdownMenuItem>
            <DropdownMenuItem
              leading={<RiRocket2Line width={22} height={22} fill={theme.colors.text} />}
              onPress={handleAddToStarterPack}
            >
              {t('starterPacks.addTo.menuItem', {
                defaultValue: 'Add/remove from starter packs',
              })}
            </DropdownMenuItem>
            {viewerOperatesAccount ? null : (
              <>
                <DropdownMenuItem
                  leading={<RiMicOffLine width={22} height={22} fill={theme.colors.text} />}
                  onPress={handleMute}
                >
                  {t('profile.muteUser', {
                    username: displayUsername,
                    defaultValue: 'Mute @{{username}}',
                  })}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  leading={<OxyForbid width={22} height={22} fill={theme.colors.error} />}
                  onPress={handleBlock}
                >
                  {t('profile.blockUser', {
                    username: displayUsername,
                    defaultValue: 'Block @{{username}}',
                  })}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  leading={<RiSpamLine width={22} height={22} fill={theme.colors.error} />}
                  onPress={handleReport}
                >
                  {t('profile.reportUser', { defaultValue: 'Report' })}
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
