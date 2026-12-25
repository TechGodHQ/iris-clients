/**
 * Resolve the platform streaming fetch used by the SSE reader (IRISC-10).
 *
 * On web, the global fetch already streams response bodies (and expo/fetch
 * resolves to it). On native, `expo/fetch` is Expo's supported streaming
 * fetch; React Native's legacy global fetch buffers the whole body, which
 * would never surface live frames. The require is lazy so tests and the web
 * bundle never initialize the native module.
 */
import { Platform } from "react-native";

export function resolveStreamingFetch(): typeof fetch {
  if (Platform.OS === "web") {
    return globalThis.fetch;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const expoFetch = require("expo/fetch") as { fetch: typeof fetch };
  return expoFetch.fetch;
}
