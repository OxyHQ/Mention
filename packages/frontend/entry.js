// Expo must initialize the web and NativeWind hosts before the shell loads
// Bloom fields. Loading a layout first can capture a partially initialized
// TextInput on a cold page load.
import '@expo/metro-runtime';
import 'expo-router/entry';
import './startup';
