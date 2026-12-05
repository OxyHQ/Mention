/**
 * Mention's transport configuration for the shared `@oxy.so/core/logger`.
 *
 * The logger itself is the SDK's — call sites import `logger` /
 * `createLogger` straight from `@oxy.so/core/logger`. This module only owns the
 * two app-level policies the SDK deliberately leaves to the consumer:
 *
 *  1. **Scrubbing.** Every entry passes through `sanitizeLogEntry` before it
 *     reaches the console, so credentials, emails, handles, URLs and record
 *     ids never land in a log line, however they were interpolated.
 *  2. **Level.** `EXPO_PUBLIC_LOG_LEVEL` wins; a namespace filter in
 *     `EXPO_PUBLIC_LOG_DEBUG` implies `debug`; otherwise `info` in development
 *     and `silent` in production — production builds have never shipped log
 *     output and keeping that is the conservative default.
 *
 * Bloom's own language logs through its standard library's `Logger`. `routeBloomLogs`
 * (`BloomLogSink.bloom`) hands those lines to this same SDK logger, under the category the `.bloom` file
 * names (the namespace its TS `createLogger` had), so they are scrubbed and levelled
 * by the two policies above. On Kotlin the host sets its own sink.
 */
import {
  configureLogger,
  consoleSink,
  createLogger,
  isDev,
  type EmittableLogLevel,
  type Logger,
  type LogLevel,
  type LogSink,
} from '@oxy.so/core/logger';

import { LOG_DEBUG_FILTER, LOG_LEVEL } from '@/config';
import { routeBloomLogLines } from './BloomLogSink.bloom';
import { sanitizeLogEntry } from './sanitize';

/**
 * `EXPO_PUBLIC_LOG_DEBUG` is a comma-separated list of namespace globs
 * (`feed,useDrafts:*`). When set, only matching namespaces emit `debug`.
 */
const DEBUG_NAMESPACE_MATCHERS = LOG_DEBUG_FILTER
  ? LOG_DEBUG_FILTER.split(',').map(
      (filter) => new RegExp(filter.replace(/[^\w:*-]/g, '').replace(/\*/g, '.*')),
    )
  : [];

function debugAllowed(namespace: string | undefined): boolean {
  if (DEBUG_NAMESPACE_MATCHERS.length === 0) return true;
  if (!namespace) return true;
  return DEBUG_NAMESPACE_MATCHERS.some((matcher) => matcher.test(namespace));
}

function resolveLevel(): LogLevel {
  if (LOG_LEVEL) return LOG_LEVEL;
  if (DEBUG_NAMESPACE_MATCHERS.length > 0) return 'debug';
  return isDev() ? 'info' : 'silent';
}

export const appLogSink: LogSink = (entry) => {
  if (entry.level === 'debug' && !debugAllowed(entry.namespace)) return;
  consoleSink(sanitizeLogEntry(entry));
};

const bloomLoggers = new Map<string, Logger>();

/** The SDK logger of a Bloom line: its category (the file's namespace), else its subsystem. */
function bloomLogger(subsystem: string, category: string): Logger {
  const namespace = category || subsystem;
  let log = bloomLoggers.get(namespace);
  if (log === undefined) {
    log = createLogger(namespace || undefined);
    bloomLoggers.set(namespace, log);
  }
  return log;
}

/** Bloom's `Logger` lines go through the SDK logger, so they are scrubbed and levelled as TS lines are. */
export function routeBloomLogs(): void {
  routeBloomLogLines((level, subsystem, category, message) => {
    bloomLogger(subsystem, category)[level as EmittableLogLevel](message);
  });
}

/** Install Mention's level + scrubbing sink on the shared SDK logger, and route Bloom's lines into it. */
export function configureAppLogging(): void {
  configureLogger({ level: resolveLevel(), sink: appLogSink });
  routeBloomLogs();
}
