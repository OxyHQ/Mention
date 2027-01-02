import { recoverChunkError } from '@/lib/chunkReload';
import type React from 'react';
import { useFaircoinWidget } from '@/stores/railWidgets';
import { Component, lazy, Suspense, type ReactNode } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { WhoToFollowWidget } from './WhoToFollowWidget';
import { TrendsWidget } from './TrendsWidget';
import { LiveRoomsWidget } from './LiveRoomsWidget';
import { TopicRailWidgets } from '../topic/TopicWidgets';
import { createLogger } from '@oxy.so/core/logger';

const FaircoinPriceWidget = lazy(() =>
  import('@/components/Faircoin/Market').then(({ FaircoinPriceWidget }) => ({
    default: FaircoinPriceWidget,
  })),
);

const logger = createLogger('WidgetManager');

class WidgetErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error: Error) {
    recoverChunkError(error);
    logger.error('Widget crashed', error);
  }
  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

function WidgetSlot({ children }: { children: ReactNode }) {
  return (
    <View style={styles.slot} collapsable={false}>
      {children}
    </View>
  );
}

// Define screen IDs for social network
export type ScreenId =
  'home' | 'explore' | 'notifications' | 'saved' | 'profile' | 'post-detail' | 'search';

interface WidgetManagerProps {
  screenId: ScreenId;
  customWidgets?: ReactNode[];
  /** The topic the topic screen is showing; its widgets sit above the trends widget. */
  topicTerm?: string | null;
}

/**
 * Widget Manager Component
 *
 * This component controls which widgets should appear on which screens.
 * It provides a centralized way to manage widget visibility based on screen context.
 */
export function WidgetManager({ screenId, customWidgets = [], topicTerm }: WidgetManagerProps) {
  const { t } = useTranslation();

  const showPrice = useFaircoinWidget();
  const getWidgetsForScreen = (screen: ScreenId): ReactNode[] => {
    switch (screen) {
      case 'home':
        return [
          <LiveRoomsWidget key="live-rooms" divider />,
          ...(showPrice
            ? [
                <Suspense key="faircoin" fallback={null}>
                  <FaircoinPriceWidget />
                </Suspense>,
              ]
            : []),
          ...(topicTerm ? [<TopicRailWidgets key="topic" term={topicTerm} />] : []),
          <TrendsWidget key="trends" divider />,
          <WhoToFollowWidget key="who-to-follow" />,
        ];

      case 'explore':
        return [<TrendsWidget key="trends" />];

      case 'notifications':
        return [
          <View key="notifications">
            <Text>{t('widgets.notifications')}</Text>
          </View>,
        ];

      case 'saved':
        return [
          <View key="saved">
            <Text>{t('widgets.savedPosts')}</Text>
          </View>,
        ];

      case 'profile':
        return [
          <View key="profile-stats">
            <Text>{t('widgets.profileStats')}</Text>
          </View>,
          <View key="engagement-stats">
            <Text>{t('widgets.engagementStats')}</Text>
          </View>,
        ];

      case 'post-detail':
        return [
          <View key="related-posts">
            <Text>{t('widgets.relatedPosts')}</Text>
          </View>,
          <View key="recently-viewed">
            <Text>{t('widgets.recentlyViewed')}</Text>
          </View>,
        ];

      case 'search':
        return [<TrendsWidget key="trends" />];

      default:
        return [];
    }
  };

  const allWidgets = [...getWidgetsForScreen(screenId), ...customWidgets];

  if (allWidgets.length === 0) {
    return null;
  }

  // No column `gap` — each widget owns its own bottom margin, see `BaseWidget`.
  return (
    <View className="flex-col">
      {allWidgets.map((widget, index) => {
        const slotKey = (widget as React.ReactElement)?.key?.toString() ?? `widget-${index}`;
        return (
          <WidgetErrorBoundary key={slotKey}>
            <WidgetSlot>{widget}</WidgetSlot>
          </WidgetErrorBoundary>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    width: '100%',
  },
});
