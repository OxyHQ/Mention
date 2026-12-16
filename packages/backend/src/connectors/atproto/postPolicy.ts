/**
 * Whether a Bluesky post nobody here follows may be imported at all: the rule a
 * stranger's post meets before anything is written for it, whether it is listed
 * under a post somebody opened (`threadReplies.ts`) or it replies to, quotes or
 * mentions one of our own accounts (Jetstream, `jetstream/ownAccountInbound.ts`).
 *
 * Left out: a post Bluesky's moderation hid or took down, one whose author is
 * labelled hidden, suspended or taken down (by themselves or by Bluesky's
 * moderation; no other labeler speaks here), and one whose author is on a
 * blocked domain or is one of our own users come back through a bridge
 * (`isRefusedOriginPerson`).
 */

import { atprotoIdentityHandle } from '@oxy.so/federation';
import { asRecord } from '../activitypub/helpers';
import { HIDDEN_ACCOUNT_LABELS } from '../originEngagement/peopleFetch';
import { isRefusedOriginPerson } from '../originEngagement/personPolicy';
import { BSKY_MODERATION_LABELER, isDid } from './constants';
import { atprotoLabelValues } from './labels';
import type { AtprotoPostView } from './post.mapper';
import { splitHandle } from './profile.mapper';

/** Post labels from Bluesky's moderation that keep a post out. */
const HIDDEN_POST_LABELS = ['!hide', '!takedown'] as const;

/** Whether the hydrated post view may be imported (see the module docblock). */
export function isAdmissibleBlueskyPost(view: AtprotoPostView): boolean {
  const did = view.author?.did;
  const handle = view.author?.handle;
  if (typeof did !== 'string' || !isDid(did) || typeof handle !== 'string' || !handle) {
    return false;
  }
  const postLabels = atprotoLabelValues(view.labels, [BSKY_MODERATION_LABELER]);
  if (HIDDEN_POST_LABELS.some((label) => postLabels.has(label))) return false;
  const authorLabels = atprotoLabelValues(asRecord(view.author)?.labels, [
    did,
    BSKY_MODERATION_LABELER,
  ]);
  if (HIDDEN_ACCOUNT_LABELS.some((label) => authorLabels.has(label))) return false;
  return !isRefusedOriginPerson({
    key: did,
    resolve: did,
    handle: splitHandle(atprotoIdentityHandle(handle, did)).federatedUsername.toLowerCase(),
  });
}
