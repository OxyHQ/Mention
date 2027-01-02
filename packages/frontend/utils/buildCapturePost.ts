import type { CreatePostRequest } from '@mention/shared-types/post';
import { buildAttachmentsPayload } from './attachmentsUtils';
import { type ComposerMediaItem, createMediaAttachmentKey } from './composeUtils';

/** Keep single-file camera and video uploads independent of the full post editor.
 * The shared attachment helpers preserve the ordering expected by the server. */
export function buildCapturePost(media: ComposerMediaItem): CreatePostRequest {
  const attachmentKey = createMediaAttachmentKey(media.id);
  return {
    content: {
      text: '',
      media: [{ id: media.id, type: media.type }],
      attachments: buildAttachmentsPayload([attachmentKey], [media], {}),
    },
    mentions: [],
    hashtags: [],
  };
}
