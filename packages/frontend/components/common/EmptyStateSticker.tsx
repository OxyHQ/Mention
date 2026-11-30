import { memo } from 'react';
import { Sticker } from '@oxy.so/bloom/sticker';
import { useSticker } from '@oxy.so/stickers/react';
import { EMPTY_STATE_STICKERS, type EmptyStateStickerName } from '@/lib/stickers';

import { VStack, toElement } from '@oxy.so/bloom-language';

/** The sticker's square edge above a checkout result. */
const SIZE = 120;

/**
 * The picture above a checkout result: a sticker from Oxy's catalogue, animated
 * where the platform can (Bloom's `Sticker` shows its still under reduced
 * motion, or while the animation loads).
 *
 * Decorative artwork. Until the sticker resolves the slot keeps its size
 * and stays empty rather than shifting the text when it arrives; if Oxy cannot
 * be reached it simply stays empty, which is still a complete checkout result.
 */
export const EmptyStateSticker = memo(function EmptyStateSticker({
  name,
}: {
  name: EmptyStateStickerName;
}) {
  const { data: sticker } = useSticker(EMPTY_STATE_STICKERS[name]);
  if (!sticker) return toElement(VStack().frame({ width: '120', height: '120' }));
  return (
    <Sticker
      animation={sticker.animation.url}
      fallback={sticker.fallback.url}
      size={SIZE}
      decorative
    />
  );
});
