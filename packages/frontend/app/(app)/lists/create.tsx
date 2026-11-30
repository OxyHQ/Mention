import { AccountPickerSearchFeedback } from '@/components/common/AccountPickerSearchFeedback';
import { useAccountPickerSearch } from '@/hooks/useAccountPickerSearch';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate';
import React, { useCallback, useState } from 'react';
import { TouchableOpacity } from 'react-native';
import { Search } from '@oxy.so/bloom/search';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import {
  ACCOUNT_LIST_MAX_DESCRIPTION_LENGTH,
  ACCOUNT_LIST_MAX_TITLE_LENGTH,
} from '@mention/shared-types/list';
import { Textarea } from '@oxy.so/bloom/textarea';
import { toast } from '@oxy.so/bloom/toast';
import { listsService } from '@/services/listsService';
import { useRouter } from '@/lib/navigation/router';
import { logger } from '@oxy.so/core/logger';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { SignInRequired } from '@/components/common/SignInRequired';
import type { User } from '@oxy.so/core';

import { Divider as LDivider, Embed, HStack, Header, RawText, ScrollView, VStack, toElement } from '@oxy.so/bloom-language';
import { Card as LCard } from '@oxy.so/bloom-language/containers';
import { Field as LField, Toggle } from '@oxy.so/bloom-language/inputs';
import { screen } from '@oxy.so/bloom-language/router';

type MinimalUser = Pick<User, 'id' | 'username' | 'name' | 'avatar'>;

const CreateListScreen = screen(function CreateListScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const {
    search,
    setSearch,
    results,
    loading: loadingSearch,
    failed: searchFailed,
    retry: retrySearch,
  } = useAccountPickerSearch(8);
  const [members, setMembers] = useState<MinimalUser[]>([]);
  const [saving, setSaving] = useState(false);

  const addMember = (u: MinimalUser) => {
    if (members.find((m) => m.id === u.id)) return;
    setMembers((prev) => [...prev, u]);
  };
  const removeMember = (id: string) => setMembers((prev) => prev.filter((m) => m.id !== id));

  const onCreate = useCallback(async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
      await listsService.create({
        title: title.trim(),
        description: description.trim() || undefined,
        isPublic,
        memberOxyUserIds: members.map((m) => m.id),
      });
      router.replace('/lists');
    } catch (error) {
      logger.error('Create list failed', error);
      toast.error(t('lists.create.failed', { defaultValue: 'Could not create the list' }));
    } finally {
      setSaving(false);
    }
  }, [title, description, isPublic, members, t, router]);

  return Embed(<SignInRequired
    label={t('lists.signInRequired', { defaultValue: 'Sign in to use lists' })}
    description={t('lists.signInRequiredDesc', {
      defaultValue:
        'Lists group the accounts you want to read together. The ones you create or follow appear here.',
    })}
  >
    {toElement(ScrollView(VStack(LField(t('lists.create.titleLabel'), Embed(<TextFieldInput
      label={t('lists.create.titleLabel')}
      value={title}
      onChangeText={setTitle}
      maxLength={ACCOUNT_LIST_MAX_TITLE_LENGTH}
      placeholder={t('lists.create.titlePlaceholder')}
    />)), LField(t('lists.create.descriptionLabel'), Embed(<Textarea
      value={description}
      onChangeText={setDescription}
      maxLength={ACCOUNT_LIST_MAX_DESCRIPTION_LENGTH}
      placeholder={t('lists.create.descriptionPlaceholder')}
      rows={3}
    />)), HStack(RawText(t('lists.create.publicLabel')).font('14').leading('20px').foreground('muted'), Toggle([isPublic, setIsPublic]).label(t('lists.create.publicLabel'))).align('center').justify('between'), LField(t('lists.create.addMembers'), Embed(<Search
      label={t('lists.create.searchUsersPlaceholder')}
      value={search}
      onChangeText={setSearch}
      onClearText={() => setSearch('')}
    />)).margin('top', 'md')).spacing('md').margin('bottom', '10'), Embed(results.length > 0 ? (
      toElement(LCard(Embed(results.map((u, index) => (
        <React.Fragment key={u.id}>
          {index > 0 && toElement(LDivider())}
          {toElement(HStack(RawText('@', u.username, ' • ', u.name.displayName).foreground('foreground'), RawText(t('lists.create.add')).foreground('primary').weight('semibold')).padding('horizontal', 'md').padding('vertical', '10').align('center').justify('between').onPress(() => addMember(u)).pressFade())}
        </React.Fragment>
      )))).style('outline').radius('md'))
    ) : (
      <AccountPickerSearchFeedback
        search={search}
        loading={loadingSearch}
        failed={searchFailed}
        retry={retrySearch}
      />
    )), members.length > 0 ? VStack(RawText(t('lists.create.members')).font('14').leading('20px').foreground('muted').margin('bottom', '6'), Embed(members.map((m) => (
      toElement(HStack(RawText('@', m.username).foreground('foreground'), VStack(RawText(t('lists.create.remove')).foreground('destructive').margin('left', '10')).onPress(() => removeMember(m.id)).pressFade()).padding('vertical', '6').align('center'), m.id)
    )))).margin('top', '10') : null, Embed(<TouchableOpacity
      disabled={saving || !title.trim()}
      onPress={onCreate}
      className={cn(
        'mt-5 py-3 rounded-[10px] items-center bg-primary',
        !title.trim() && 'opacity-60',
      )}
    >
      {toElement(RawText(saving ? t('lists.create.saving') : t('lists.create.createButton')).foreground('onPrimary').weight('bold'))}
    </TouchableOpacity>)).contentMargins('lg'))}
  </SignInRequired>).header(Header(t('lists.create.title')).backLabel(t('common.back', { defaultValue: 'Back' })).inPage());
});

export default function AvailableCreateListScreen() {
  return (
    <SupervisedFeatureGate>
      <CreateListScreen />
    </SupervisedFeatureGate>
  );
}
