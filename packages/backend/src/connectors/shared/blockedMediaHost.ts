/**
 * Media left at its origin (`./originMedia`) exists only through the media proxy,
 * so a federation block has to stop the proxy too.
 */

import { config } from '../../config';
import { isModerationBlockedUrl } from '../activitypub/constants';

export { isModerationBlockedUrl as isBlockedMediaOrigin };

/** Whether the media routes refuse `url`: `enforce`, and a published block covers its host. */
export function isRefusedMediaHost(url: string): boolean {
  return config.federation.unrequestedMedia === 'enforce' && isModerationBlockedUrl(url);
}
