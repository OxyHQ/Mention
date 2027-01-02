// Expo Router supplies href and onClick. RN Web's Pressable would replace
// onClick with its own press responder and leave the browser to reload the
// document. View renders an anchor for href and preserves Expo's handler.
export { View as LinkSurface } from 'react-native';
