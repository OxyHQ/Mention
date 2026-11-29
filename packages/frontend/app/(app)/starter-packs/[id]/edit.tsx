import { FormSkeleton, ListSkeleton } from '@/components/loading/ContentSkeleton';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { SpinnerIcon } from '@oxy.so/bloom/loading';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView, useScreenBack } from '@oxy.so/bloom/screen';
import { Avatar } from '@oxy.so/bloom/avatar';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { Button } from '@oxy.so/bloom/button';
import { Card } from '@oxy.so/bloom/card';
import { Divider } from '@oxy.so/bloom/divider';
import { Field } from '@oxy.so/bloom/field';
import { Item } from '@oxy.so/bloom/item';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { RiCloseCircleLine } from '@oxy.so/bloom/icons/RiCloseCircleLine';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiGroupLine } from '@oxy.so/bloom/icons/RiGroupLine';
import { Search } from '@oxy.so/bloom/search';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import {
  STARTER_PACK_MAX_DESCRIPTION_LENGTH,
  STARTER_PACK_MAX_NAME_LENGTH,
} from '@mention/shared-types/list';
import { Textarea } from '@oxy.so/bloom/textarea';
import { toast } from '@oxy.so/bloom/toast';
import { useTheme } from '@oxy.so/bloom/theme';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';

import { starterPacksService } from '@/services/starterPacksService';
import { confirmDestructive } from '@/utils/alerts';
import { displayNameOrHandle } from '@/utils/displayName';
import { cn } from '@/lib/utils';
import { logger } from '@oxy.so/core/logger';
import type { User } from '@oxy.so/core';

interface MemberProfile {
  id: string;
  username: string;
  name: {
    displayName: string;
  };
  avatar?: string;
}

const SEARCH_DEBOUNCE_MS = 300;
const MAX_MEMBERS = 150;

/**
 * Starter pack edit screen (owner only). Mirrors the list member editor at
 * `app/(app)/lists/[id]/edit.tsx`:
 * - name + description persist via `PUT /starter-packs/:id` on Save.
 * - members add/remove persist immediately via the dedicated member endpoints.
 * - the pack can be deleted (with a destructive confirm).
 *
 * Owner gating lives on the detail screen (the Edit entry point only shows for
 * the owner); this screen re-verifies ownership once the pack loads.
 */
export default function EditStarterPackScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const packId = String(id);
  const { user, oxyServices } = useAuth();
  const theme = useTheme();
  const back = useScreenBack();
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [members, setMembers] = useState<MemberProfile[]>([]);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<MemberProfile[]>([]);
  const [searching, setSearching] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());

  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const memberIdSet = useMemo(() => new Set(members.map((m) => m.id)), [members]);
  const atCapacity = members.length >= MAX_MEMBERS;
  const remainingCapacity = Math.max(MAX_MEMBERS - members.length, 0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const pack = await starterPacksService.get(packId);
      if (pack.ownerOxyUserId && user?.id && pack.ownerOxyUserId !== user.id) {
        setError('You can only edit your own starter packs');
        return;
      }
      setName(pack.name ?? '');
      setDescription(pack.description ?? '');
      // Members are hydrated server-side (identity + fully-resolved avatar URL);
      // the browser has no service credential for the bulk user lookup, so we
      // read them straight from the detail response instead of resolving ids.
      setMembers(
        (pack.members ?? []).map((m) => ({
          id: m.id,
          username: m.username,
          name: { displayName: displayNameOrHandle(m.displayName, m.username) },
          avatar: m.avatar ?? undefined,
        })),
      );
    } catch (e) {
      logger.warn('Failed to load starter pack for editing', { error: e });
      setError('Could not load this starter pack');
    } finally {
      setLoading(false);
    }
  }, [packId, user?.id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    [],
  );

  const runSearch = useCallback(
    (q: string) => {
      setSearch(q);
      if (searchTimer.current) clearTimeout(searchTimer.current);
      const trimmed = q.trim();
      if (!trimmed) {
        setResults([]);
        setSearching(false);
        return;
      }
      setSearching(true);
      searchTimer.current = setTimeout(async () => {
        try {
          const res = await oxyServices.users.search(trimmed, { limit: 10 });
          setResults(
            res.data.map((profile: User) => ({
              id: profile.id,
              username: profile.username,
              name: {
                displayName: displayNameOrHandle(profile.name.displayName, profile.username),
              },
              avatar: profile.avatar ?? undefined,
            })),
          );
        } catch (e) {
          logger.warn('searchProfiles failed', { error: e });
          setResults([]);
        } finally {
          setSearching(false);
        }
      }, SEARCH_DEBOUNCE_MS);
    },
    [oxyServices],
  );

  const clearSearch = useCallback(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setSearch('');
    setResults([]);
    setSearching(false);
  }, []);

  const setPending = useCallback((uid: string, on: boolean) => {
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(uid);
      else next.delete(uid);
      return next;
    });
  }, []);

  const addMember = useCallback(
    async (profile: MemberProfile) => {
      if (memberIdSet.has(profile.id) || pendingIds.has(profile.id)) return;
      if (members.length >= MAX_MEMBERS) {
        toast(`A starter pack can hold up to ${MAX_MEMBERS} accounts`, { type: 'error' });
        return;
      }
      setPending(profile.id, true);
      // Optimistic insert.
      setMembers((prev) => [profile, ...prev]);
      try {
        await starterPacksService.addMembers(packId, [profile.id]);
        toast(`Added @${profile.username}`, { type: 'success' });
      } catch (e) {
        logger.error('Add member failed', e);
        setMembers((prev) => prev.filter((m) => m.id !== profile.id));
        toast('Failed to add member', { type: 'error' });
      } finally {
        setPending(profile.id, false);
      }
    },
    [packId, memberIdSet, members.length, pendingIds, setPending],
  );

  const removeMember = useCallback(
    async (profile: MemberProfile) => {
      if (pendingIds.has(profile.id)) return;
      setPending(profile.id, true);
      // Optimistic removal.
      const previous = members;
      setMembers((prev) => prev.filter((m) => m.id !== profile.id));
      try {
        await starterPacksService.removeMembers(packId, [profile.id]);
        toast(`Removed @${profile.username}`, { type: 'success' });
      } catch (e) {
        logger.error('Remove member failed', e);
        setMembers(previous);
        toast('Failed to remove member', { type: 'error' });
      } finally {
        setPending(profile.id, false);
      }
    },
    [packId, members, pendingIds, setPending],
  );

  const saveDetails = useCallback(async () => {
    const trimmedName = name.trim();
    if (!trimmedName || savingDetails) return;
    setSavingDetails(true);
    try {
      await starterPacksService.update(packId, {
        name: trimmedName,
        description: description.trim() || undefined,
        memberOxyUserIds: members.map((m) => m.id),
      });
      toast('Starter pack updated', { type: 'success' });
      back?.();
    } catch (e) {
      logger.error('Update starter pack failed', e);
      toast('Failed to update starter pack', { type: 'error' });
    } finally {
      setSavingDetails(false);
    }
  }, [packId, name, description, members, savingDetails, back]);

  const deletePack = useCallback(async () => {
    const confirmed = await confirmDestructive(
      'Delete starter pack?',
      'This permanently removes the pack. This cannot be undone.',
    );
    if (!confirmed) return;
    try {
      await starterPacksService.remove(packId);
      router.replace('/starter-packs');
    } catch (e) {
      logger.error('Failed to delete starter pack', e);
      toast('Failed to delete starter pack', { type: 'error' });
    }
  }, [packId, router]);

  const header = (
    <PageHeader title="Edit starter pack" backLabel={t('common.back', { defaultValue: 'Back' })} />
  );

  if (loading) {
    return (
      <Screen header={header}>
        <ScreenScrollView>
          <FormSkeleton />
        </ScreenScrollView>
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen header={header}>
        <ScreenScrollView
          contentView
          contentContainerStyle={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            paddingHorizontal: 32,
          }}
        >
          <RiCloseCircleLine size="3xl" fill={theme.colors.textSecondary} />
          <Text className="text-muted-foreground text-base text-center">{error}</Text>
          <TouchableOpacity onPress={load}>
            <Text className="text-primary text-sm font-semibold">Try again</Text>
          </TouchableOpacity>
        </ScreenScrollView>
      </Screen>
    );
  }

  return (
    <Screen header={header}>
      <ScreenScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <View className="gap-3 mb-3">
          <Field label="Name">
            <TextFieldInput
              label="Name"
              value={name}
              onChangeText={setName}
              maxLength={STARTER_PACK_MAX_NAME_LENGTH}
              placeholder="e.g. Tech people to follow"
            />
          </Field>

          <Field label="Description">
            <Textarea
              value={description}
              onChangeText={setDescription}
              maxLength={STARTER_PACK_MAX_DESCRIPTION_LENGTH}
              placeholder="What is this starter pack about?"
              rows={3}
            />
          </Field>

          {/* Add accounts: themed Bloom search field + result rows. The
              description carries the member count; at capacity the error
              replaces it and says why the field no longer accepts input. */}
          <Field
            label="Add accounts"
            description={`${members.length}/${MAX_MEMBERS}`}
            error={
              atCapacity ? 'This starter pack is full. Remove an account to add another.' : null
            }
          >
            <Search
              label="Search people"
              value={search}
              onChangeText={runSearch}
              onClearText={clearSearch}
              editable={!atCapacity}
            />
          </Field>
        </View>

        {searching && (
          <View className="flex-row items-center gap-2 mt-2.5">
            <ListSkeleton count={2} />
            <Text className="text-muted-foreground text-xs font-primary">Searching…</Text>
          </View>
        )}

        {results.length > 0 && (
          <Card border="thin" elevation="none" radius="radius-16" style={{ marginTop: 10 }}>
            {results.map((u, index) => {
              const already = memberIdSet.has(u.id);
              const busy = pendingIds.has(u.id);
              const blockedByCap = atCapacity && !already;
              return (
                <React.Fragment key={u.id}>
                  {index > 0 && <Divider />}
                  <Item
                    leading={
                      <Avatar
                        source={u.avatar}
                        name={u.name.displayName}
                        size={40}
                        variant={MEDIA_VARIANT_AVATAR}
                      />
                    }
                    title={u.name.displayName}
                    subtitle={`@${u.username}`}
                    onPress={blockedByCap || already || busy ? undefined : () => addMember(u)}
                    accessibilityLabel={
                      already ? `${u.name.displayName} already added` : `Add ${u.name.displayName}`
                    }
                    trailing={
                      already ? (
                        <Button
                          appearance="subtle"
                          tone="neutral"
                          size="sm"
                          disabled
                          icon={<RiCheckLine size="xs" fill={theme.colors.success} />}
                          accessibilityLabel={`${u.name.displayName} added`}
                        >
                          Added
                        </Button>
                      ) : (
                        <Button
                          appearance="solid"
                          tone="accent"
                          size="sm"
                          loading={busy}
                          disabled={blockedByCap}
                          icon={<RiAddLine size="xs" fill={theme.colors.primaryForeground} />}
                          onPress={() => addMember(u)}
                          accessibilityLabel={`Add ${u.name.displayName}`}
                        >
                          Add
                        </Button>
                      )
                    }
                  />
                </React.Fragment>
              );
            })}
          </Card>
        )}

        {/* Current members. */}
        <View className="flex-row items-center justify-between mt-5 mb-1.5">
          <Text className="text-sm text-foreground font-semibold font-primary">
            Members ({members.length})
          </Text>
          {!atCapacity && members.length > 0 && (
            <Text className="text-xs text-muted-foreground font-primary">
              {remainingCapacity} {remainingCapacity === 1 ? 'spot' : 'spots'} left
            </Text>
          )}
        </View>

        {members.length === 0 ? (
          <View className="items-center justify-center py-10 gap-3">
            <RiGroupLine width={40} height={40} fill={theme.colors.textSecondary} />
            <Text className="text-muted-foreground text-sm text-center font-primary">
              Search above to add people to this starter pack
            </Text>
          </View>
        ) : (
          <Card border="thin" elevation="none" radius="radius-16">
            {members.map((m, index) => {
              const busy = pendingIds.has(m.id);
              return (
                <React.Fragment key={m.id}>
                  {index > 0 && <Divider />}
                  <Item
                    leading={
                      <Avatar
                        source={m.avatar}
                        name={m.name.displayName}
                        size={40}
                        variant={MEDIA_VARIANT_AVATAR}
                      />
                    }
                    title={m.name.displayName}
                    subtitle={`@${m.username}`}
                    trailing={
                      <Button
                        appearance="plain"
                        tone="neutral"
                        size="sm"
                        loading={busy}
                        onPress={() => removeMember(m)}
                        iconOnly
                        icon={<RiDeleteBinLine size="sm" fill={theme.colors.error} />}
                        accessibilityLabel={`Remove ${m.name.displayName}`}
                      />
                    }
                  />
                </React.Fragment>
              );
            })}
          </Card>
        )}

        <TouchableOpacity
          disabled={savingDetails || !name.trim()}
          onPress={saveDetails}
          className={cn(
            'mt-5 py-3 rounded-[10px] items-center bg-primary flex-row justify-center gap-2',
            (savingDetails || !name.trim()) && 'opacity-60',
          )}
          accessibilityRole="button"
          accessibilityLabel="Save starter pack"
        >
          {savingDetails && <SpinnerIcon size={16} color={theme.colors.primaryForeground} />}
          <Text className="text-primary-foreground font-bold font-primary">
            {savingDetails ? 'Saving...' : 'Save changes'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={deletePack}
          className="mt-3 py-3 rounded-[10px] items-center border border-border"
          accessibilityRole="button"
          accessibilityLabel="Delete starter pack"
        >
          <Text className="text-destructive font-semibold font-primary">Delete starter pack</Text>
        </TouchableOpacity>
      </ScreenScrollView>
    </Screen>
  );
}
