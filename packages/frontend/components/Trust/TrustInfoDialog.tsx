import { useCallback, useEffect, useState } from 'react';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('TrustInfoDialog');

export interface TrustInfoOptions {
  /** The score (0-100) of the account whose badge was pressed; shown as "this account". */
  score?: number;
}

type ContentModule = typeof import('./TrustInfoDialogContent');

// The explainer is drawn only after a badge is pressed, so it loads then, through
// this one `import()`, and stays out of the web boot chunk (AppProviders mounts
// the host on every page). A failed load is not kept: the next request retries.
let loadedContent: ContentModule | undefined;
let loadingContent: Promise<ContentModule> | undefined;

function loadContent(): Promise<ContentModule> {
  loadingContent ??= import('./TrustInfoDialogContent').then(
    (module) => {
      loadedContent = module;
      return module;
    },
    (error: unknown) => {
      loadingContent = undefined;
      throw error;
    },
  );
  return loadingContent;
}

let globalShowTrustInfo: ((options: TrustInfoOptions) => void) | null = null;

/**
 * Open the trust badge explainer from anywhere. Routed to the single
 * `TrustInfoDialogProvider` host mounted in the providers tree, so the badge
 * instances a screen draws share ONE dialog. No-ops if the host isn't mounted.
 */
export function showTrustInfo(options: TrustInfoOptions = {}) {
  globalShowTrustInfo?.(options);
}

/**
 * Single global host for the trust badge explainer. Mount once near the app root
 * (see `AppProviders`).
 *
 * BOOT-SAFETY (critical): mounted eagerly at app boot, before the async i18n init
 * effect has run, so it must NOT call a suspenseful hook (`useTranslation` throws
 * a promise while i18n initializes, which would discard the root render and
 * deadlock the app on a blank screen). It owns ONLY the request store and
 * renders NOTHING until `showTrustInfo` is called; everything translated or
 * dialog-dependent lives in `TrustInfoDialogContent`, loaded and mounted on demand.
 */
export function TrustInfoDialogProvider() {
  const [options, setOptions] = useState<TrustInfoOptions | null>(null);
  const [content, setContent] = useState(loadedContent);

  useEffect(() => {
    globalShowTrustInfo = (opts) => {
      setOptions(opts);
      if (loadedContent) {
        setContent(loadedContent);
        return;
      }
      loadContent().then(setContent, (error: unknown) => {
        // Nothing opens; the next request loads it again.
        logger.warn('The trust explainer did not load', { error });
        setOptions(null);
      });
    };
    return () => {
      globalShowTrustInfo = null;
    };
  }, []);

  const handleClose = useCallback(() => {
    setOptions(null);
  }, []);

  // No pending request, or its explainer still loading → render nothing.
  // Crucially this returns BEFORE any suspenseful hook exists, keeping boot safe.
  if (!options || !content) return null;
  return <content.TrustInfoDialogContent options={options} onClose={handleClose} />;
}
