'use strict';

// The jest-expo preset's setupFiles run @react-native/jest-preset's setup first.
// That setup redefines `window` on the global object, which throws under
// jest-environment-jsdom (the jsdom Window's `window` property is
// non-configurable). jest.preset.setup.js keeps the React Native setup for the
// node environment and skips only that collision for the jsdom hook suites.
const expoPreset = require('jest-expo/jest-preset');

module.exports = {
  ...expoPreset,
  testMatch: ['**/*.unit.test.{ts,tsx}'],
  setupFiles: [require.resolve('./jest.preset.setup.js')],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg)',
  ],
};
