import { useLocalSearchParams } from '@/lib/navigation/router';
import type React from 'react';
import { useState, useRef, useEffect } from 'react';
import {
  Text,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  type TextInputInstance,
} from 'react-native';
import { toast } from '@oxy.so/bloom/toast';
import { useDialogControl } from '@oxy.so/bloom/dialog';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { Screen, ScreenScrollView, useScreenBack } from '@oxy.so/bloom/screen';
import { RiRepeat2Line } from '@oxy.so/bloom/icons/RiRepeat2Line';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import type { CreateRepostRequest } from '@mention/shared-types/feed';
import type { FeedItem } from '@/db';
import PostContentText from '@/components/Post/PostContentText';

import UserName from './UserName';
import { useContentSafeAreaInsets } from '@oxy.so/bloom/layout';
import { useAuth } from '@oxy.so/services/ui/client';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { usePostsStore } from '../stores/postsStore';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { logger } from '@oxy.so/core/logger';

import { Divider as LDivider, Embed, HStack, Icon, RawText, VStack, toElement } from '@oxy.so/bloom-language';
import { Dialog as LDialog } from '@oxy.so/bloom-language/overlays';

const MAX_CHARACTERS = 280;

const RepostScreen: React.FC = () => {
  const { user } = useAuth();
  const { id: postId } = useLocalSearchParams<{ id: string }>();
  const insets = useContentSafeAreaInsets();
  const theme = useTheme();
  const { t } = useTranslation();
  const back = useScreenBack();

  const [content, setContent] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const discardControl = useDialogControl();
  const [originalPost, setOriginalPost] = useState<FeedItem | null>(null);
  const textInputRef = useRef<TextInputInstance>(null);

  const getPostById = usePostsStore((state) => state.getPostById);
  const createRepost = usePostsStore((state) => state.createRepost);

  useEffect(() => {
    const loadOriginal = async () => {
      try {
        if (!postId) return;
        // Try from SQLite cache first
        const found = usePostsStore.getState().getPostFromDb(postId);
        if (found) setOriginalPost(found);
        else {
          const fetched = await getPostById(String(postId));
          setOriginalPost(fetched);
        }
      } catch {
        logger.error('Failed to load original post for boost');
      }
    };
    loadOriginal();
  }, [postId, getPostById]);

  const characterCount = content.length;
  const isOverLimit = characterCount > MAX_CHARACTERS;
  const canRepost = !isOverLimit && !isSubmitting;

  const handleRepost = async () => {
    if (!canRepost || !user || !originalPost || !postId) return;

    setIsSubmitting(true);

    try {
      // Create boost request
      const repostRequest: CreateRepostRequest = {
        originalPostId: postId,
        content: content.trim() ? { text: content.trim() } : undefined,
        mentions: [],
        hashtags: [],
      };

      // Add to backend and store using posts store
      await createRepost(repostRequest);

      // Navigate back
      back?.();

      // Show success feedback
      toast('Post boosted successfully!', { type: 'success' });
    } catch {
      logger.error('Error boosting');
      toast('Failed to boost. Please try again.', { type: 'error' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (content.trim().length > 0) {
      discardControl.open();
    } else {
      back?.();
    }
  };

  if (!originalPost) {
    return toElement(VStack(Embed(<Text className="text-lg text-center" style={{ marginTop: 100 }}>
      Post not found
    </Text>)).flex('1'));
  }

  return (
    <KeyboardAvoidingView
      className="flex-1"
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <Screen
        header={
          toElement(VStack(HStack(VStack(RawText('Cancel').foreground('primary').font('16').leading('normal').weight('semibold')).padding('vertical', 'sm').padding('horizontal', 'md').onPress(handleCancel).pressFade(), HStack(Embed(<TouchableOpacity
            className="rounded-full px-5 py-2"
            style={[!canRepost && { opacity: 0.5 }]}
            onPress={handleRepost}
            disabled={!canRepost}
          >
            <Text className="text-base font-bold" style={[!canRepost && { opacity: 0.7 }]}>
              {isSubmitting ? 'Boosting...' : 'Boost'}
            </Text>
          </TouchableOpacity>)).align('center')).padding('horizontal', 'lg').padding('bottom', 'md').safeAreaPadding('top', 'content').justify('between').align('center'), LDivider()).background('background'))
        }
      >
        <ScreenScrollView
          contentView
          contentContainerStyle={{ paddingHorizontal: 16 }}
          showsVerticalScrollIndicator={false}
        >
          {/* Boost Header */}
          {toElement(HStack(Icon(RiRepeat2Line).size('md').foreground('primary'), RawText('Boost').foreground('primary').font('16').leading('normal').weight('semibold').margin('left', 'sm')).padding('vertical', 'md').align('center'))}
          {toElement(LDivider())}

          {/* Original Post */}
          {toElement(VStack(HStack(Embed(<AccountAvatar
            account={originalPost.user}
            source={originalPost.user.avatar ?? undefined}
            size={32}
            variant={MEDIA_VARIANT_AVATAR}
            style={{ marginRight: 8 }}
          />), VStack(Embed(<UserName
            name={originalPost.user.name?.displayName}
            handle={getNormalizedUserHandle(originalPost.user) ?? undefined}
            verified={originalPost.user.verified}
            variant="small"
            style={{ handle: { fontSize: 13 } }}
          />)).flex('1')).align('center').margin('bottom', 'sm'), Embed(<PostContentText
            content={originalPost.content}
            postId={originalPost.id}
            previewChars={Infinity}
          />)).padding('vertical', 'lg').margin('top', 'lg'))}
          {toElement(LDivider())}

          {/* Boost Input */}
          {toElement(VStack(HStack(Embed(<AccountAvatar
            account={user ?? undefined}
            source={user?.avatar}
            size={48}
            variant={MEDIA_VARIANT_AVATAR}
            style={{ marginRight: 12 }}
          />), VStack(RawText(user?.name.displayName).foreground('foreground').font('16').leading('normal').weight('bold').margin('bottom', '2xs'), RawText('@', user?.username).foreground('muted').font('14').leading('20px')).justify('center')).margin('bottom', 'md'), Embed(<TextInput
            ref={textInputRef}
            className="text-foreground"
            style={{
              fontSize: 20,
              lineHeight: 28,
              minHeight: 120,
              textAlignVertical: 'top',
              color: theme.colors.text,
            }}
            placeholder={t('compose.commentPlaceholder')}
            placeholderTextColor={theme.colors.textTertiary}
            value={content}
            onChangeText={setContent}
            multiline
            autoFocus
            maxLength={MAX_CHARACTERS + 50}
            textAlignVertical="top"
          />), /* Character Count */ HStack(Embed(<Text
            className="text-muted-foreground text-sm font-medium"
            style={isOverLimit ? { color: theme.colors.error } : undefined}
          >
            {characterCount}
          </Text>), RawText('/', MAX_CHARACTERS).foreground('muted').font('14').leading('20px').margin('left', '2xs')).justify('end').align('center').margin('top', 'lg').margin('bottom', 'xl')).flex('1').margin('top', 'lg'))}
        </ScreenScrollView>
      </Screen>
      {toElement(LDialog().title('Discard Boost?').message('Are you sure you want to discard this boost?').buttons([
        {
          label: 'Discard',
          color: 'destructive',
          onPress: () => back?.(),
        },
        {
          label: 'Keep Editing',
          color: 'cancel',
        },
      ]).control(discardControl))}
    </KeyboardAvoidingView>
  );
};

export default RepostScreen;
