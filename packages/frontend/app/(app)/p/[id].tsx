// `/p/[id]`: the screen is `[id].bloom`, beside this file. Expo Router's route discovery
// (`expo-router/_ctx*`) matches `.[tj]sx?` files only, so this file is the route it finds.
import { preloadCompactReplyComposer } from '@/components/Post/compactReplyComposerLoader';

// The reply footer is the compact reply composer, its own chunk on the web:
// start it as this route loads, not when the post first renders.
void preloadCompactReplyComposer().catch(() => undefined);

export { default } from './[id].bloom';
