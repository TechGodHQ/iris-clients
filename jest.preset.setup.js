'use strict';

// Replacement for the jest-expo preset's `setupFiles` list (see jest.config.js).
//
// The preset normally runs @react-native/jest-preset's setup first, then
// jest-expo's own setup. @react-native/jest-preset 0.88 defines `window` on the
// global object with Object.defineProperties; under jest-environment-jsdom the
// global object IS the jsdom Window, whose `window` property is non-configurable,
// so that define throws `TypeError: Cannot redefine property: window` and the
// suite never runs. jest-expo's own setup then loads React Native's
// NativeModules, which needs the React Native preset's mocks.
//
// The two jsdom hook suites import only React, @testing-library/react and the
// local hooks; their iris-api dependency is jest.mock()ed, so neither the React
// Native preset nor jest-expo's native-module mocks are needed there. For that
// environment we therefore skip both setup modules and define only the plain
// globals app code may read, leaving jsdom's global object untouched.
// Node-environment tests keep the full React Native + jest-expo setup chain.
if (typeof globalThis.window !== 'object') {
  require('@react-native/jest-preset/jest/setup.js');
  require('jest-expo/src/preset/setup.js');
} else {
  if (typeof globalThis.__DEV__ === 'undefined') globalThis.__DEV__ = true;
  if (typeof globalThis.nativeFabricUIManager === 'undefined') {
    globalThis.nativeFabricUIManager = {};
  }
  if (typeof globalThis.IS_REACT_ACT_ENVIRONMENT === 'undefined') {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  }
  if (typeof globalThis.IS_REACT_NATIVE_TEST_ENVIRONMENT === 'undefined') {
    globalThis.IS_REACT_NATIVE_TEST_ENVIRONMENT = true;
  }
}
