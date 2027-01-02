import { lazy, Suspense, useCallback, useEffect, useState } from 'react';

const ChannelInfoDialogContent = lazy(() => import('./ChannelInfoDialogContent'));

let globalShowChannelInfo: (() => void) | null = null;

/**
 * Open the channel explainer. Routed to the single `ChannelInfoDialogProvider`
 * host in the providers tree rather than mounted beside the marker that asks for
 * it, so the dialog outlives the header's own render and there is one instance
 * however many markers a screen draws. No-ops if the host isn't mounted yet.
 */
export function showChannelInfo() {
  globalShowChannelInfo?.();
}

// Translations can suspend before i18n initializes. Keep the lazy boundary below the
// root's initialization effect and mount the translated dialog only on request.
export function ChannelInfoDialogProvider() {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    globalShowChannelInfo = () => {
      setIsOpen(true);
    };
    return () => {
      globalShowChannelInfo = null;
    };
  }, []);

  const handleClose = useCallback(() => {
    setIsOpen(false);
  }, []);

  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <ChannelInfoDialogContent onClose={handleClose} />
    </Suspense>
  );
}
