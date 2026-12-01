import { View, type ViewStyle } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { Button } from '@oxy.so/bloom/button';
import { RiArrowLeftLine } from '@oxy.so/bloom/icons/RiArrowLeftLine';
import { useContentSafeAreaInsets } from '@oxy.so/bloom/layout';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

interface ErrorProps {
  title?: string;
  message?: string;
  onRetry?: () => void | Promise<void>;
  onGoBack?: () => void;
  hideBackButton?: boolean;
  sideBorders?: boolean;
  style?: ViewStyle;
}

/**
 * A whole screen that failed to load: the shared EmptyState in its error form
 * — the "could not load" sticker, a retry — with a quieter way back beneath it.
 */
export function Error({
  title = 'Something went wrong',
  message = 'An unexpected error occurred. Please try again.',
  onRetry,
  onGoBack,
  hideBackButton = false,
  style,
}: ErrorProps) {
  const router = useRouter();
  const insets = useContentSafeAreaInsets();

  const handleGoBack = () => {
    if (onGoBack) {
      onGoBack();
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.push('/');
    }
  };

  return (
    <View
      className="flex-1 justify-center items-center py-8 px-6"
      style={[{ paddingTop: insets.top + 32, paddingBottom: insets.bottom + 32 }, style]}
    >
      {toElement(
        EmptyState({
          error: {
            title,
            message,
            onRetry: onRetry
              ? async () => {
                  await onRetry();
                }
              : undefined,
          },
          footer: hideBackButton ? undefined : (
            <Button
              appearance="subtle"
              tone="neutral"
              leadingIcon={RiArrowLeftLine}
              onPress={handleGoBack}
            >
              {router.canGoBack() ? 'Go back' : 'Go home'}
            </Button>
          ),
        }),
      )}
    </View>
  );
}
