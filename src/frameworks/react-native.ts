import { both, CODE, CONFIG_EXT, type FrameworkDefinition } from './types.ts';

const PACKAGES = ['react-native', 'react', 'expo', 'expo-router', 'typescript', 'metro', '@expo/metro-config', 'babel-preset-expo', '@react-native/babel-preset'];

export const reactNative: FrameworkDefinition = {
  name: 'react-native',
  detect: { deps: ['react-native', 'expo'], configs: [] },
  setup: ({ deps, manifestEntries }) => ({
    // Expo Router loads every file under app/ by convention; without it, index.js or App.tsx is the entry.
    entries: manifestEntries(),
    entryPatterns: [...('expo-router' in deps ? both(`app/**/*.${CODE}`) : []), `{index,App}.${CODE}`, `app.config.${CONFIG_EXT}`, `metro.config.${CONFIG_EXT}`],
    inputPatterns: ['app.json', 'eas.json'],
    packages: PACKAGES,
  }),
  generated: ['.expo/**'],
  env: ['EXPO_PUBLIC_*'],
  platforms: ['ios', 'android', 'native', 'web'],
};
