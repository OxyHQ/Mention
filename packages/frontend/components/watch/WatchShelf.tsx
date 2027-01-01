import type { ReactElement } from 'react';
import { View, Text } from 'react-native';
import { Carousel, CarouselItem } from '@oxy.so/bloom/carousel';
export function WatchShelf({
  title,
  inset,
  width,
  action,
  children,
}: {
  title: string;
  inset: number;
  width: number;
  action?: ReactElement;
  children: ReactElement[];
}) {
  if (!children.length) return null;
  return (
    <Carousel
      accessibilityLabel={title}
      header={
        <View className="flex-row items-center gap-3">
          <Text accessibilityRole="header" className="text-xl font-bold text-white">
            {title}
          </Text>
          {action}
        </View>
      }
      inset={inset}
      showDots={false}
      gap={12}
      hideUnavailableArrows
    >
      {children.map((child) => (
        <CarouselItem key={child.key} width={width}>
          {child}
        </CarouselItem>
      ))}
    </Carousel>
  );
}
