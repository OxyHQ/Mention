import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { StoryLayer } from '@mention/shared-types/story';
import { StoryStickerEditor, type StoryStickerGesture } from '@oxy.so/bloom/chat-people';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import type { Placement } from './storyLayerDraft';
import { StorySticker } from './StoryStickers';

interface Props {
  width: number;
  layers: StoryLayer[];
  disabled: boolean;
  onPlace: (id: string, placement?: Placement) => void;
  onSelect: (layer: StoryLayer) => void;
}

export function StoryStickerCanvas({ width, layers, disabled, onPlace, onSelect }: Props) {
  const { t } = useTranslation();
  const [gesture, setGesture] = useState<StoryStickerGesture>();
  const frame = { width, height: (width * 16) / 9 };
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {layers.map((layer) => (
        <StoryStickerEditor
          key={layer.id}
          testID={`story-edit-${layer.id}`}
          accessibilityLabel={layer.text || t('stories.create.sticker.sticker')}
          layer={layer}
          frame={frame}
          disabled={disabled || layer.id === 'caption'}
          onPress={() => onSelect(layer)}
          onChange={(placement) => onPlace(layer.id, placement)}
          onRemove={() => onPlace(layer.id)}
          onGestureChange={setGesture}
        >
          <StorySticker layer={layer} paused={disabled} />
        </StoryStickerEditor>
      ))}
      {gesture?.active && !disabled && (
        <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
          {gesture.guideX && <View style={[styles.vertical, { left: '50%' }]} />}
          {gesture.guideY && <View style={[styles.horizontal, { top: '50%' }]} />}
          {gesture.guideTop && <View style={[styles.horizontal, { top: '13%' }]} />}
          {gesture.guideBottom && <View style={[styles.horizontal, { top: '87%' }]} />}
          {gesture.guideLeft && <View style={[styles.vertical, { left: '6%' }]} />}
          {gesture.guideRight && <View style={[styles.vertical, { left: '94%' }]} />}
          <View
            style={{ top: (frame.height - 56) * 0.95 }}
            className={`self-center size-14 rounded-full justify-center items-center ${gesture.overTrash ? 'bg-destructive' : 'bg-black/60'}`}
          >
            <RiDeleteBinLine size="lg" fill="white" />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  horizontal: { position: 'absolute', height: 1, width: '100%', backgroundColor: 'white' },
  vertical: { position: 'absolute', width: 1, height: '100%', backgroundColor: 'white' },
});
