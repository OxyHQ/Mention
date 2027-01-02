// Use directly inside <Link asChild>. Put activation handlers on Link itself.
// Native Expo Router forwards onPress to the child. Web forwards onClick
// instead, so LinkSurface.web.ts uses a different host.
export { Pressable as LinkSurface } from 'react-native';
