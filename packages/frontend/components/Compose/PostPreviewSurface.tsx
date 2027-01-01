import type React from 'react';
import { View, ScrollView } from 'react-native';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import type { HydratedPost } from '@mention/shared-types';
import PostItem from '@/components/Feed/PostItem';

export interface PostPreviewSurfaceProps {
  post: HydratedPost;
  title: string;
  /** One line under the title — the publish time, a thread count, a warning. */
  subtitle?: React.ReactNode;
  /** Full-width strip between the title and the post (e.g. a past-due notice). */
  notice?: React.ReactNode;
  onBack: () => void;
  /** The actions for this particular preview. */
  children?: React.ReactNode;
}

/**
 * How an unpublished post will look once it goes out.
 *
 * Local drafts, account drafts and scheduled posts share one preview. Its
 * header belongs to the open dialog so Android Back, Escape and the visible
 * arrow all return to the active tab. Unmounting restores the list header.
 *
 * It renders through `PostItem` — the SAME component the feed and post detail
 * render — deliberately: a preview built from its own markup would start telling
 * the truth and quietly stop the first time either side changed.
 *
 * The post is INERT (`pointerEvents="none"`). Two reasons, both real: `PostItem`'s
 * tap target opens `/p/<id>`, which for an unpublished post is a 404 by the ACL
 * protecting it (and for a draft is not a URL at all); and liking, boosting or
 * voting on something that has not been published is not a meaningful action.
 * Scrolling still works — the ScrollView is outside the inert subtree.
 */
const PostPreviewSurface: React.FC<PostPreviewSurfaceProps> = ({
  post,
  title,
  subtitle,
  notice,
  onBack,
  children,
}) => {
  useDialogHeader({ title, onBack, showClose: false });

  return (
    <View className="flex-1">
      {subtitle ? <View className="px-4 pb-2">{subtitle}</View> : null}
      {notice}

      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        {/*
          Inert on purpose — see the component doc. The wrapper carries no
          styling of its own so the post renders at exactly its feed width.
        */}
        <View pointerEvents="none">
          <PostItem post={post} />
        </View>
      </ScrollView>

      {children}
    </View>
  );
};

export default PostPreviewSurface;
