// Polyfill URL/URLSearchParams for the React Native jest environment
// (jest-environment-node via @react-native/jest-preset does not expose browser globals).
// The hook tests opt into jest-environment-jsdom, whose global object does not
// carry Node's TextEncoder/TextDecoder; Expo's winter URL runtime needs them at
// module evaluation, so define them before touching global URL.
import {
  TextDecoder as NodeTextDecoder,
  TextEncoder as NodeTextEncoder,
} from 'util';
import { URL as NodeURL, URLSearchParams as NodeURLSearchParams } from 'url';

const g = global as Record<string, unknown>;
if (!g['TextEncoder']) g['TextEncoder'] = NodeTextEncoder;
if (!g['TextDecoder']) g['TextDecoder'] = NodeTextDecoder;
if (!g['URL']) g['URL'] = NodeURL;
if (!g['URLSearchParams']) g['URLSearchParams'] = NodeURLSearchParams;

// AsyncStorage ships an official in-memory jest mock; the gateway settings
// store uses it for the device-persisted URL (never a token).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
