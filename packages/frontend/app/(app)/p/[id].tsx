import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { useLocalSearchParams } from '@/lib/navigation/router';
import PostDetailScreen from '@/components/Post/PostDetailScreen';
import { preloadCompactReplyComposer } from '@/components/Post/compactReplyComposerLoader';

// The reply footer is the compact reply composer, its own chunk on the web:
// start it as this route loads, not when the post first renders.
void preloadCompactReplyComposer().catch(() => undefined);

export default function PostRoute() {
  const panel = useOptionalPanelRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PostDetailScreen postId={id ?? ''} onBack={panel?.back} />;
}
