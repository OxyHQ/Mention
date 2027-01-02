import { useRef, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_STORY_CLOSE_FRIENDS } from '@mention/shared-types/story';
import { Button } from '@oxy.so/bloom/button';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { Loading } from '@oxy.so/bloom/loading';
import { Search } from '@oxy.so/bloom/search';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { EmptyState } from '@/components/common/EmptyState';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { normalizeApiError } from '@/utils/apiError';
import {
  type CloseFriend,
  readCloseFriends,
  searchCloseFriends,
  setCloseFriend,
} from './closeFriendService';
import { useStickerSearch } from './useStickerSearch';
import { useStoryAccess } from './useStoryAccess';

interface EditorProps {
  owner: string;
  signal?: AbortSignal;
  onSaving?: (saving: boolean) => void;
}

/** One editor for Privacy and the audience of an unpublished story. */
export default function CloseFriends(props: EditorProps) {
  const { t } = useTranslation();
  const { viewer, epoch } = useStoryAccess();
  if (!viewer || viewer !== props.owner || epoch === undefined || props.signal?.aborted) {
    return <Loading accessibilityLabel={t('common.loading')} />;
  }
  return <List key={JSON.stringify([viewer, epoch])} {...props} epoch={epoch} />;
}

const PAGE = 25;
type Change = { person: CloseFriend; include: boolean };

function update(members: CloseFriend[], { person, include }: Change) {
  const rest = members.filter((entry) => entry.id !== person.id);
  return include ? [person, ...rest] : rest;
}

function List({ owner: viewer, epoch, signal, onSaving }: EditorProps & { epoch: number }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { capture, isMounted } = usePublicationContinuation();
  const key = viewerQueryKeys.closeFriends(viewer, epoch);
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readCloseFriends(viewer, signal),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [change, setChange] = useState<Change>();
  const saving = useRef(false);
  const members = change ? update(list.data ?? [], change) : (list.data ?? []);
  const full = members.length >= MAX_STORY_CLOSE_FRIENDS;
  const term = list.isSuccess && !full ? query.trim().replace(/^@/, '') : '';
  const search = useStickerSearch(term, searchCloseFriends, signal, 1);

  // A failed write rolls back the visible row without changing the shared
  // answer. The story editor cannot publish before this audience is settled.
  async function save(next: Change) {
    const current = capture();
    if (!current || signal?.aborted || list.isFetching || saving.current) return;
    saving.current = true;
    onSaving?.(true);
    setChange(next);
    try {
      await setCloseFriend(viewer, next.person.id, next.include);
      if (current() && !signal?.aborted) {
        client.setQueryData<CloseFriend[]>(key, (old) => old && update(old, next));
      } else {
        // Settings may already have closed and reopened during the request.
        void client.invalidateQueries({ queryKey: key, exact: true });
      }
    } catch (error) {
      if (current() && !signal?.aborted) {
        const atLimit = normalizeApiError(error).code === 'CLOSE_FRIENDS_LIMIT';
        toast(t(atLimit ? 'stories.closeFriends.full' : 'stories.actionFailed'), { type: 'error' });
      }
    } finally {
      saving.current = false;
      if (isMounted()) setChange(undefined);
      onSaving?.(false);
    }
  }

  const loading = <Loading accessibilityLabel={t('common.loading')} />;
  const failure = (retry: () => unknown) => (
    <EmptyState
      error={{
        title: t('common.error'),
        message: t('stories.actionFailed'),
        onRetry: async () => {
          await retry();
        },
      }}
    />
  );
  if (list.isPending) return loading;
  if (list.isError) return failure(() => list.refetch());

  const listed = new Set(members.map(({ id }) => id));
  const found = search.rows.filter(({ id }) => id !== viewer && !listed.has(id));
  const row = (person: CloseFriend, include: boolean) => {
    const name =
      person.account.name?.displayName ||
      person.handle ||
      t('settings.privacy.mutedAccounts.unknown');
    return (
      <GroupedSectionItem
        key={person.id}
        wrapControl
        icon={<AccountAvatar account={person.account} size="sm" />}
        title={name}
        description={name === person.handle ? undefined : person.handle}
        rightElement={
          <Button
            size="sm"
            appearance="subtle"
            tone="neutral"
            disabled={!!change || list.isFetching}
            onPress={() => save({ person, include })}
            accessibilityLabel={t(
              include ? 'stories.closeFriends.addLabel' : 'stories.closeFriends.removeLabel',
              { name },
            )}
          >
            {t(include ? 'common.add' : 'common.remove')}
          </Button>
        }
      />
    );
  };
  return (
    <View className="gap-4">
      <Text>{t('stories.closeFriends.description')}</Text>
      {full ? (
        <Text>{t('stories.closeFriends.full')}</Text>
      ) : (
        <Search
          label={t('stories.closeFriends.search')}
          value={query}
          onChangeText={setQuery}
          onClearText={() => setQuery('')}
          autoCapitalize="none"
          autoCorrect={false}
        />
      )}
      {!!term &&
        (search.loading ? (
          loading
        ) : search.failed ? (
          failure(search.retry)
        ) : found.length ? (
          <GroupedSection>{found.map((person) => row(person, true))}</GroupedSection>
        ) : (
          <Text>{t('settings.privacy.noUsersFound')}</Text>
        ))}
      <SettingsSection label={t('stories.closeFriends.listTitle', { total: members.length })}>
        {members.length ? (
          <GroupedSection>
            {members.slice(0, limit).map((person) => row(person, false))}
          </GroupedSection>
        ) : (
          <EmptyState
            title={t('stories.closeFriends.empty')}
            subtitle={t('stories.closeFriends.emptyDesc')}
            action={{
              label: t('header.refresh'),
              onPress: () => void list.refetch(),
              loading: list.isRefetching,
              disabled: !!change,
            }}
          />
        )}
        {members.length > limit && (
          <Button appearance="plain" onPress={() => setLimit((value) => value + PAGE)}>
            {t('common.loadMore')}
          </Button>
        )}
      </SettingsSection>
    </View>
  );
}
