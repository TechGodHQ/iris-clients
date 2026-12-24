/**
 * Gateway connection resolution for the browser and native clients.
 *
 * Web: the exported bundle is served by the tailnet gateway, so the client
 * calls the same origin at /api. The gateway adds the Iris bearer token
 * server-side; the browser never holds a credential.
 *
 * Native: the gateway base URL comes from build-time config
 * (EXPO_PUBLIC_GATEWAY_URL or app.json extra.gatewayUrl) and can be changed
 * from the settings screen. The override is stored on the device; no token is
 * stored anywhere.
 *
 * Endpoint policy (unchanged from the pilot): https everywhere; http only for
 * loopback or verified Tailscale hosts (100.64.0.0/10, *.ts.net). Credentials,
 * query strings and fragments are rejected so a token can never ride in a URL.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { Platform } from "react-native";

/** Path prefix the gateway exposes on its own origin. */
export const API_PREFIX = "/api";

/** Device-storage key for the native gateway URL override (never a token). */
export const GATEWAY_STORAGE_KEY = "iris.gateway.url";

let _override: string | null = null;

export function isWeb(): boolean {
  return Platform.OS === "web";
}

/** Same-origin API base for the exported web client. */
export function webApiBase(): string {
  const origin =
    (globalThis as { location?: { origin?: string } }).location?.origin ?? "";
  if (!origin) throw new Error("Web origin is unavailable");
  return `${origin}${API_PREFIX}`;
}

/**
 * Validates a gateway URL.
 *
 * Accepts:
 *   - https:// — any host (required for all remote use)
 *   - http:// — ONLY for:
 *       localhost, 127.0.0.1, ::1            (loopback)
 *       100.64.0.0/10 CIDR range             (Tailscale CGNAT addresses)
 *       *.ts.net                             (Tailscale MagicDNS hostnames)
 *
 * Deliberate policy: http:// to *.local or *.internal is NOT permitted because
 * those suffixes are not evidence of a real tailnet. Rejects non-http(s)
 * schemes, userinfo (user:pass@), query strings and fragments.
 *
 * Returns the cleaned origin+path on success, throws a user-visible message on
 * failure.
 */
export function validateEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Invalid URL — enter a full URL starting with https://");
  }

  if (url.username || url.password) {
    throw new Error("Endpoint must not include credentials in the URL");
  }
  if (url.search) {
    throw new Error("Endpoint must not include a query string");
  }
  if (url.hash) {
    throw new Error("Endpoint must not include a fragment");
  }

  const scheme = url.protocol; // "https:" or "http:"
  const host = url.hostname.toLowerCase();

  if (scheme === "https:") {
    return url.origin + url.pathname.replace(/\/+$/, "");
  }

  if (scheme === "http:") {
    const isAllowedLocal = isLoopback(host) || isTailscaleHost(host);
    if (!isAllowedLocal) {
      throw new Error(
        "HTTP is only allowed for loopback (localhost/127.0.0.1) or verified Tailscale hosts (100.64.x.x or *.ts.net). Use https:// for all other networks."
      );
    }
    return url.origin + url.pathname.replace(/\/+$/, "");
  }

  throw new Error("Endpoint must use https:// (or http:// for loopback/tailnet only)");
}

/** API base for a configured gateway URL: <gateway>/api. */
export function gatewayApiBase(gatewayUrl: string): string {
  return `${validateEndpoint(gatewayUrl)}${API_PREFIX}`;
}

/**
 * Build-time native gateway URL. The environment variable wins over
 * app.json extra so an EAS/build profile can override the checked-in value.
 * Invalid values are treated as absent; the settings screen then prompts.
 */
export function buildTimeGatewayUrl(): string | null {
  const fromEnv =
    typeof process !== "undefined"
      ? process.env.EXPO_PUBLIC_GATEWAY_URL
      : undefined;
  const extra = Constants.expoConfig?.extra as
    | Record<string, unknown>
    | undefined;
  const fromExtra = extra?.gatewayUrl;
  const raw =
    (typeof fromEnv === "string" && fromEnv.trim()) ||
    (typeof fromExtra === "string" && fromExtra.trim()) ||
    "";
  if (!raw) return null;
  try {
    return validateEndpoint(raw);
  } catch {
    return null;
  }
}

/** In-memory override, set at boot and when the settings screen saves. */
export function setGatewayUrlOverride(url: string | null): void {
  _override = url === null ? null : validateEndpoint(url);
}

export function getGatewayUrlOverride(): string | null {
  return _override;
}

/** Current native gateway URL: device override first, then build config. */
export function configuredGatewayUrl(): string | null {
  return _override ?? buildTimeGatewayUrl();
}

/** API base the SDK client must use. Never carries a token. */
export function apiBaseUrl(): string {
  if (isWeb()) return webApiBase();
  const gateway = configuredGatewayUrl();
  if (!gateway) throw new Error("Gateway URL is not configured");
  return gatewayApiBase(gateway);
}

export async function loadStoredGatewayUrl(): Promise<string | null> {
  const raw = await AsyncStorage.getItem(GATEWAY_STORAGE_KEY);
  if (!raw) return null;
  try {
    return validateEndpoint(raw);
  } catch {
    return null;
  }
}

/** Validates, persists and activates a native gateway URL. Returns the clean URL. */
export async function storeGatewayUrl(url: string): Promise<string> {
  const cleaned = validateEndpoint(url);
  await AsyncStorage.setItem(GATEWAY_STORAGE_KEY, cleaned);
  _override = cleaned;
  return cleaned;
}

export async function clearStoredGatewayUrl(): Promise<void> {
  await AsyncStorage.removeItem(GATEWAY_STORAGE_KEY);
  _override = null;
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function isTailscaleHost(host: string): boolean {
  // Actual Tailscale CGNAT range: 100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
  if (isTailscaleIP(host)) return true;
  // Tailscale MagicDNS: hostnames end in .ts.net
  if (host.endsWith(".ts.net")) return true;
  return false;
}

function isTailscaleIP(host: string): boolean {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false;
  const parts = host.split(".").map(Number);
  return parts.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}
