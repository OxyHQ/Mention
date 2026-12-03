import { Storage } from '@/utils/storage';
import { viewerStorageKey, type ViewerId } from '@/lib/viewerQueryKeys';

/**
 * Which version of each topic's notice the viewer dismissed, on this device.
 *
 * One entry per topic holding the dismissed version, never a growing list: when
 * the text or the figures change the version changes and the notice comes back,
 * and an old dismissal costs nothing to keep. Kept per viewer so a shared device
 * does not carry one person's dismissal to another, and in local storage so a
 * signed-out reader's choice holds too.
 */
const STORAGE_KEY = '@mention_topic_context_dismissed:v1';

type Dismissed = Record<string, string>;

const storageKey = (viewerId: ViewerId) => viewerStorageKey(STORAGE_KEY, viewerId);

async function readDismissed(viewerId: ViewerId): Promise<Dismissed> {
  const stored = await Storage.get<Dismissed>(storageKey(viewerId));
  return stored && typeof stored === 'object' ? stored : {};
}

export async function isTopicContextDismissed(
  viewerId: ViewerId,
  topicId: string,
  contentVersion: string,
): Promise<boolean> {
  return (await readDismissed(viewerId))[topicId] === contentVersion;
}

export async function dismissTopicContext(
  viewerId: ViewerId,
  topicId: string,
  contentVersion: string,
): Promise<void> {
  const dismissed = await readDismissed(viewerId);
  await Storage.set(storageKey(viewerId), { ...dismissed, [topicId]: contentVersion });
}
