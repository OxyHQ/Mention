import { Activity } from 'react';
import { useAppShellPanel } from '@oxy.so/bloom/app-shell';
import { View, Platform } from 'react-native';
import { SearchBar } from './SearchBar.bloom';
import { WidgetManager } from './widgets/WidgetManager';
import { useTopicRailStore } from '@/stores/topicRailStore';
import { RightBarFooter } from './rail/RightBarFooter.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

export function RightBar() {
  const panel = useAppShellPanel();
  const visible = panel.visibilityReady !== false && panel.active !== false;
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <RightBarContent />
    </Activity>
  );
}

function RightBarContent() {
  const topicTerm = useTopicRailStore((state) => state.term);

  return (
    // No column `gap` — each child owns its own bottom margin, see `BaseWidget`.
    <View className="flex-col px-[14px] pt-4">
      {toElement(SearchBar())}
      <WidgetManager screenId="home" topicTerm={topicTerm} />
      {Platform.OS === 'web' && toElement(RightBarFooter(), 'footer')}
    </View>
  );
}
