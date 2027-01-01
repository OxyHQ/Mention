import { View } from 'react-native';
import { watchedShare } from './resumePoint';

export function ResumeBar({ position, duration }: { position?: number; duration?: number | null }) {
  const fraction = watchedShare(position, duration);
  if (!fraction) return null;
  return (
    <View className="absolute inset-x-0 bottom-0 h-1 bg-white/40">
      <View className="h-full bg-red-600" style={{ width: `${fraction * 100}%` }} />
    </View>
  );
}
