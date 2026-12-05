import { useState, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { Button } from '@oxy.so/bloom/button';
import {
  AppErrorFallback,
  ErrorBoundary,
  buildErrorReport,
  type ErrorBoundaryFallbackContext,
} from '@oxy.so/bloom/error-boundary';
import { ScrollArea } from '@oxy.so/bloom/layout';
import { toElement } from '@oxy.so/bloom-language/core';
import { createLogger } from '@oxy.so/core/logger';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { recoverChunkError } from '@/lib/chunkReload';

const logger = createLogger('ErrorBoundary');
const MAX_RETRIES = 3;

/** The one report for the app and panel boundaries. */
export function reportBoundaryError(error: Error, errorInfo: ErrorInfo): void {
  recoverChunkError(error);
  logger.error('Error caught by boundary', error, { errorInfo });
}

function AppRecovery({ error, errorInfo, retry, retryCount }: ErrorBoundaryFallbackContext) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const canRetry = retryCount < MAX_RETRIES;

  return (
    <ScrollArea style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
      {toElement(
        EmptyState({
          illustration: 'unavailable',
          containerStyle: { flex: 1, paddingVertical: 32 },
          title: t('error.boundary.title'),
          subtitle: canRetry
            ? t('error.boundary.message')
            : t('error.boundary.exhausted', {
                defaultValue: 'This keeps failing. Close and reopen the app.',
              }),
          action: canRetry ? { label: t('error.boundary.retry'), onPress: retry } : undefined,
          footer: (
            <Button
              appearance="plain"
              tone="neutral"
              onPress={async () => {
                try {
                  setCopied(await Clipboard.setStringAsync(buildErrorReport(error, errorInfo)));
                } catch {
                  setCopied(false);
                }
              }}
            >
              {copied
                ? t('common.copied', { defaultValue: 'Copied' })
                : t('error.boundary.copyDetails', { defaultValue: 'Copy error details' })}
            </Button>
          ),
          testID: 'app-error-state',
        }),
      )}
    </ScrollArea>
  );
}

/** The boundary runs inside BloomProvider. The plain fallback can still recover
 * if the themed illustration or another dependency of the recovery view fails. */
export function AppRootErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <ErrorBoundary
      onError={reportBoundaryError}
      fallback={(ctx) => (
        <ErrorBoundary
          fallback={
            <AppErrorFallback
              {...ctx}
              title={t('error.boundary.title')}
              message={t('error.boundary.message')}
              maxRetries={MAX_RETRIES}
            />
          }
        >
          <AppRecovery {...ctx} />
        </ErrorBoundary>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
