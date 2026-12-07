import { useCallback, useEffect, useState } from 'react';
import { createLogger } from '@oxy.so/core/logger';

const logger = createLogger('FediverseInfoDialog');

export interface FediverseInfoOptions {
  /**
   * When true, the final step's primary action reads "Turn on sharing" and runs
   * `onEnable` before closing (used when the viewer's sharing is currently off),
   * instead of simply dismissing.
   */
  showEnableCta?: boolean;
  /** Runs the enable flow when the final-step CTA is pressed (with showEnableCta). */
  onEnable?: () => void;
}

type ContentModule = typeof import('./FediverseInfoDialogContent');

// The explainer is drawn only after a badge or the settings button asks for it,
// so it loads then, through this one `import()`, and stays out of the web boot
// chunk (AppProviders mounts the host on every page). A failed load is not kept:
// the next request retries.
let loadedContent: ContentModule | undefined;
let loadingContent: Promise<ContentModule> | undefined;

function loadContent(): Promise<ContentModule> {
  loadingContent ??= import('./FediverseInfoDialogContent').then(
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

let globalShowFediverseInfo: ((options: FediverseInfoOptions) => void) | null = null;

/**
 * Open the Threads-style educational fediverse flow from anywhere. Routed to the
 * single `FediverseInfoDialogProvider` host mounted in the providers tree, so the
 * many fediverse badge instances a screen renders share ONE dialog rather than
 * each mounting their own. No-ops if the host isn't mounted yet.
 */
export function showFediverseInfo(options: FediverseInfoOptions = {}) {
  globalShowFediverseInfo?.(options);
}

/**
 * Single global host for the fediverse educational flow. Mount once near the app
 * root (see `AppProviders`).
 *
 * BOOT-SAFETY (critical): this host is mounted eagerly at app boot — before the
 * async i18n init effect in `RootLayout` has run. It must therefore NOT call any
 * suspenseful hook (notably `useTranslation`, which throws a promise while
 * react-i18next is still initializing under its default `useSuspense: true`). A
 * suspend here would discard the root render, so the i18n-init effect never
 * commits, its promise never resolves, and the whole app deadlocks on a blank
 * screen with no error. So the host owns ONLY the request store and renders
 * NOTHING until `showFediverseInfo` is called — which also defers the Dialog's
 * reanimated bottom-sheet, so nothing heavy mounts at boot. All translation- and
 * dialog-dependent UI lives in `FediverseInfoDialogContent`, loaded and mounted on demand,
 * by which point i18n is long ready.
 */
export function FediverseInfoDialogProvider() {
  const [options, setOptions] = useState<FediverseInfoOptions | null>(null);
  const [content, setContent] = useState(loadedContent);

  useEffect(() => {
    globalShowFediverseInfo = (opts) => {
      setOptions(opts);
      if (loadedContent) {
        setContent(loadedContent);
        return;
      }
      loadContent().then(setContent, (error: unknown) => {
        // Nothing opens; the next request loads it again.
        logger.warn('The fediverse explainer did not load', { error });
        setOptions(null);
      });
    };
    return () => {
      globalShowFediverseInfo = null;
    };
  }, []);

  const handleClose = useCallback(() => {
    setOptions(null);
  }, []);

  // No pending request, or its explainer still loading → render nothing.
  // Crucially this returns BEFORE any suspenseful hook exists in this component,
  // keeping app boot safe.
  if (!options || !content) return null;

  return <content.FediverseInfoDialogContent options={options} onClose={handleClose} />;
}
