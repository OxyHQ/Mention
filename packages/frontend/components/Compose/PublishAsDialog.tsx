import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { memo, useCallback, useMemo } from 'react';
import { Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { publishingAccounts } from '@/lib/operatedAccounts';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { Dialog } from '@oxy.so/bloom/dialog';
import { Item } from '@oxy.so/bloom/item';
import { Switch } from '@oxy.so/bloom/switch';
import { useAuth } from '@oxy.so/services/ui/client';
import { getNormalizedUserHandle, type AccountNode } from '@oxy.so/core';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { displayNameOrHandle } from '@/utils/displayName';

const PICKER_AVATAR_SIZE = 36;

interface PublishAsDialogProps {
  /** Whether the picker is on screen. Controlled by the composer. */
  open: boolean;
  /** The account the box being edited publishes as, or `null` for the author themselves. */
  selectedOxyUserId: string | null;
  /**
   * `null` publishes as the author, on their own profile, as always.
   *
   * The whole {@link AccountNode} rather than its id: the lane picker needs the
   * publisher's own role to know which of the two lane endpoints it may call, and
   * the composer already has the answer here — passing the id alone would buy a
   * second fetch of a list this dialog just read.
   */
  onSelect: (account: AccountNode | null) => void;
  onClose: () => void;
  /**
   * Whether a copy of the post is boosted onto the author's own profile.
   *
   * Optional because it is only a real question for a post the composer can
   * actually boost afterwards — a single post, published now. Omitted, the
   * switch is not drawn, rather than drawn and ignored. Whichever it is must not
   * change while the dialog is CLOSING: the panel is fully opaque for most of its
   * exit, so a prop that flips on dismissal reflows the card in front of an
   * author who just dismissed it.
   */
  alsoPostToProfile?: boolean;
  onAlsoPostToProfileChange?: (value: boolean) => void;
}

/**
 * The selected account signs this post. The writer keeps their own session
 * and can separately boost the published post to their personal profile.
 */
const PublishAsDialog = memo(function PublishAsDialog({
  open,
  selectedOxyUserId,
  onSelect,
  onClose,
  alsoPostToProfile,
  onAlsoPostToProfileChange,
}: PublishAsDialogProps) {
  const { t } = useTranslation();
  const { user, oxyServices, canUsePrivateApi } = useAuth();

  // Gated on `open` as well as on the session: the dialog stays mounted for the
  // whole compose so it can animate in and out, and a composer whose author never
  // touches the avatar — a reply, an edit, most posts — must not pay for the
  // account graph. Cached across opens, so only the first one waits.
  const { data: accounts = [], isLoading } = useQuery<AccountNode[]>({
    queryKey: viewerQueryKeys.operatedAccounts(user?.id),
    queryFn: () => oxyServices.accounts.list(),
    enabled: canUsePrivateApi && open,
  });

  const otherAccounts = useMemo(() => publishingAccounts(accounts, user?.id), [accounts, user?.id]);

  const handleSelect = useCallback(
    (account: AccountNode | null) => {
      onSelect(account);
      onClose();
    },
    [onSelect, onClose],
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('compose.publishAs.title', { defaultValue: 'Post as' })}
      label={t('compose.publishAs.title', { defaultValue: 'Post as' })}
    >
      <Item
        onPress={() => handleSelect(null)}
        leading={
          <AccountAvatar
            account={user ?? undefined}
            source={user?.avatar}
            size={PICKER_AVATAR_SIZE}
            variant={MEDIA_VARIANT_AVATAR}
            verified={Boolean(user?.verified)}
          />
        }
        title={t('compose.publishAs.none', { defaultValue: 'Myself' })}
        subtitle={t('compose.publishAs.noneSubtitle', {
          defaultValue: 'The post goes out under your own name, as always',
        })}
        selected={selectedOxyUserId === null}
        trailing={
          selectedOxyUserId === null ? (
            <Text className="text-primary text-[13px] font-semibold">
              {t('compose.publishAs.current', { defaultValue: 'Current' })}
            </Text>
          ) : undefined
        }
      />

      {isLoading ? (
        <ListSkeleton />
      ) : otherAccounts.length === 0 ? (
        <Text className="text-center text-sm text-muted-foreground py-6 px-6">
          {t('compose.publishAs.empty', {
            defaultValue: 'You do not operate any other account yet.',
          })}
        </Text>
      ) : (
        otherAccounts.map((account) => {
          const handle = getNormalizedUserHandle(account.account) ?? '';
          return (
            <Item
              key={account.accountId}
              onPress={() => handleSelect(account)}
              leading={
                <AccountAvatar
                  account={account.account}
                  source={account.account.avatar}
                  size={PICKER_AVATAR_SIZE}
                  variant={MEDIA_VARIANT_AVATAR}
                  verified={Boolean(account.account.verified)}
                />
              }
              title={displayNameOrHandle(
                account.account.name?.displayName,
                handle ? `@${handle}` : '',
              )}
              subtitle={handle ? `@${handle}` : undefined}
              selected={account.accountId === selectedOxyUserId}
              trailing={
                account.accountId === selectedOxyUserId ? (
                  <Text className="text-primary text-[13px] font-semibold">
                    {t('compose.publishAs.current', { defaultValue: 'Current' })}
                  </Text>
                ) : undefined
              }
            />
          );
        })
      )}

      {/* Only a post published as somebody else can also be somewhere else — an
          ordinary post is already on the author's profile, so the question has no
          meaning there. */}
      {selectedOxyUserId && alsoPostToProfile !== undefined && onAlsoPostToProfileChange ? (
        <View className="mt-2 flex-row items-center gap-3 rounded-2xl border border-border px-3 py-3">
          <View className="flex-1">
            <Text className="text-foreground text-[15px] font-semibold">
              {t('compose.publishAs.alsoPostToProfile', {
                defaultValue: 'Also post to my profile',
              })}
            </Text>
            <Text className="text-muted-foreground text-[13px]">
              {t('compose.publishAs.alsoPostToProfileHint', {
                defaultValue: 'Reposts the post onto your own profile once it is published.',
              })}
            </Text>
          </View>
          <Switch checked={alsoPostToProfile} onCheckedChange={onAlsoPostToProfileChange} />
        </View>
      ) : null}
    </Dialog>
  );
});

export default PublishAsDialog;
