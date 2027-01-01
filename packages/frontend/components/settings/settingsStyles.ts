import { StyleSheet } from 'react-native';

export const settingsStyles = StyleSheet.create({
  // Bloom's SettingsModal already insets every page. Applying the standalone
  // prompt's horizontal padding again truncates long sign-in labels on phones.
  authPrompt: { paddingHorizontal: 0 },
});
