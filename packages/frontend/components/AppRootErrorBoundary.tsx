import type { ErrorInfo, ReactNode } from 'react';
import { AppErrorFallback, ErrorBoundary } from '@oxy.so/bloom/error-boundary';
import { createLogger } from '@oxy.so/core/logger';
import { recoverChunkError } from '@/lib/chunkReload';

const logger = createLogger('ErrorBoundary');

/** The one report for every boundary: this last-resort one and the shell's panels. */
export function reportBoundaryError(error: Error, errorInfo: ErrorInfo): void {
  recoverChunkError(error);
  logger.error('Error caught by boundary', error, { errorInfo });
}

// This runs outside the app's providers. Use only Bloom's standalone recovery here.
export function AppRootErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      onError={reportBoundaryError}
      fallback={(ctx) => (
        <AppErrorFallback {...ctx} maxRetries={3} showDetails={false} copyDetails={false} />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
