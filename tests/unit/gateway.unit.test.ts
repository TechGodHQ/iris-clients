/**
 * Unit tests for the gateway connection module (IRISC-17).
 *
 * Covers endpoint policy (unchanged), same-origin web base, native gateway
 * base construction, build-time config precedence and the device-stored URL
 * override. No token is ever part of this module.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  apiBaseUrl,
  buildTimeGatewayUrl,
  clearStoredGatewayUrl,
  configuredGatewayUrl,
  gatewayApiBase,
  GATEWAY_STORAGE_KEY,
  loadStoredGatewayUrl,
  setGatewayUrlOverride,
  storeGatewayUrl,
  validateEndpoint,
  webApiBase,
} from "../../src/lib/gateway";

afterEach(async () => {
  setGatewayUrlOverride(null);
  await AsyncStorage.clear();
  delete process.env.EXPO_PUBLIC_GATEWAY_URL;
  delete (globalThis as Record<string, unknown>).location;
});

describe("validateEndpoint", () => {
  it("accepts https URL", () => {
    expect(validateEndpoint("https://iris.example.invalid")).toBe(
      "https://iris.example.invalid"
    );
  });

  it("accepts https URL with path", () => {
    expect(validateEndpoint("https://iris.example.invalid/api/v1")).toBe(
      "https://iris.example.invalid/api/v1"
    );
  });

  it("strips trailing slash from https URL", () => {
    expect(validateEndpoint("https://iris.example.invalid/")).toBe(
      "https://iris.example.invalid"
    );
  });

  it("accepts http://localhost", () => {
    expect(validateEndpoint("http://localhost:8080")).toContain("http://localhost");
  });

  it("accepts http://127.0.0.1", () => {
    expect(validateEndpoint("http://127.0.0.1:9999")).toContain("http://127.0.0.1");
  });

  it("accepts Tailscale CGNAT IP 100.64.x.x", () => {
    expect(validateEndpoint("http://100.64.1.50:8080")).toContain("http://100.64.1.50");
  });

  it("accepts Tailscale CGNAT IP 100.127.x.x", () => {
    expect(validateEndpoint("http://100.127.255.1")).toContain("http://100.127.255.1");
  });

  it("accepts Tailscale MagicDNS *.ts.net", () => {
    expect(validateEndpoint("http://iris-server.tailnet-name.ts.net")).toContain(
      "http://iris-server.tailnet-name.ts.net"
    );
  });

  it("rejects http:// to non-tailscale IP (e.g. 192.168.x.x)", () => {
    expect(() => validateEndpoint("http://192.168.1.10")).toThrow();
  });

  it("rejects http:// *.local (not a tailnet proof)", () => {
    expect(() => validateEndpoint("http://iris.local:8080")).toThrow();
  });

  it("rejects http:// *.internal (not a tailnet proof)", () => {
    expect(() => validateEndpoint("http://iris.internal")).toThrow();
  });

  it("rejects http:// non-loopback arbitrary host", () => {
    expect(() => validateEndpoint("http://iris.example.invalid")).toThrow();
  });

  it("rejects ftp://", () => {
    expect(() => validateEndpoint("ftp://iris.example.invalid")).toThrow();
  });

  it("rejects URL with username", () => {
    expect(() => validateEndpoint("https://user@iris.example.invalid")).toThrow();
  });

  it("rejects URL with password", () => {
    expect(() => validateEndpoint("https://user:pass@iris.example.invalid")).toThrow();
  });

  it("rejects URL with query string (potential token leak)", () => {
    expect(() => validateEndpoint("https://iris.example.invalid?token=abc")).toThrow();
  });

  it("rejects URL with fragment", () => {
    expect(() => validateEndpoint("https://iris.example.invalid#section")).toThrow();
  });

  it("rejects non-URL garbage", () => {
    expect(() => validateEndpoint("not-a-url")).toThrow();
  });

  it("rejects empty string", () => {
    expect(() => validateEndpoint("")).toThrow();
  });

  it("rejects a public HTTP hostname beginning with Tailscale-like octets", () => {
    expect(() => validateEndpoint("http://100.64.attacker.com")).toThrow();
  });
});

describe("gateway API base", () => {
  it("appends /api to a validated gateway URL", () => {
    expect(gatewayApiBase("https://iris.tailnet.ts.net")).toBe(
      "https://iris.tailnet.ts.net/api"
    );
  });

  it("strips a trailing slash before appending /api", () => {
    expect(gatewayApiBase("https://iris.tailnet.ts.net/")).toBe(
      "https://iris.tailnet.ts.net/api"
    );
  });

  it("keeps a gateway path prefix", () => {
    expect(gatewayApiBase("https://host.example.invalid/iris")).toBe(
      "https://host.example.invalid/iris/api"
    );
  });

  it("rejects an insecure remote gateway URL", () => {
    expect(() => gatewayApiBase("http://iris.example.invalid")).toThrow();
  });
});

describe("native gateway resolution", () => {
  it("uses the stored/activated override for the SDK base", () => {
    setGatewayUrlOverride("https://gw.tailnet.ts.net");
    expect(configuredGatewayUrl()).toBe("https://gw.tailnet.ts.net");
    expect(apiBaseUrl()).toBe("https://gw.tailnet.ts.net/api");
  });

  it("throws when no gateway is configured", () => {
    setGatewayUrlOverride(null);
    process.env.EXPO_PUBLIC_GATEWAY_URL = "";
    expect(() => apiBaseUrl()).toThrow("Gateway URL is not configured");
  });

  it("prefers EXPO_PUBLIC_GATEWAY_URL over app.json extra", () => {
    process.env.EXPO_PUBLIC_GATEWAY_URL = "https://env-gw.tailnet.ts.net";
    expect(buildTimeGatewayUrl()).toBe("https://env-gw.tailnet.ts.net");
  });

  it("ignores an invalid build-time gateway URL", () => {
    process.env.EXPO_PUBLIC_GATEWAY_URL = "http://evil.example.invalid";
    expect(buildTimeGatewayUrl()).toBeNull();
  });
});

describe("web same-origin base", () => {
  it("builds <origin>/api", () => {
    (globalThis as Record<string, unknown>).location = {
      origin: "https://client.example.invalid",
    };
    expect(webApiBase()).toBe("https://client.example.invalid/api");
  });

  it("throws without a web origin", () => {
    expect(() => webApiBase()).toThrow("Web origin is unavailable");
  });
});

describe("device storage of the gateway URL", () => {
  it("stores, loads and activates a validated gateway URL", async () => {
    const saved = await storeGatewayUrl("https://gw.tailnet.ts.net/");
    expect(saved).toBe("https://gw.tailnet.ts.net");
    expect(await AsyncStorage.getItem(GATEWAY_STORAGE_KEY)).toBe(
      "https://gw.tailnet.ts.net"
    );

    setGatewayUrlOverride(null);
    expect(await loadStoredGatewayUrl()).toBe("https://gw.tailnet.ts.net");
  });

  it("never stores an invalid URL", async () => {
    await expect(storeGatewayUrl("http://iris.example.invalid")).rejects.toThrow();
    expect(await AsyncStorage.getItem(GATEWAY_STORAGE_KEY)).toBeNull();
  });

  it("ignores an invalid stored value", async () => {
    await AsyncStorage.setItem(GATEWAY_STORAGE_KEY, "not-a-url");
    expect(await loadStoredGatewayUrl()).toBeNull();
  });

  it("clears the stored override", async () => {
    await storeGatewayUrl("https://gw.tailnet.ts.net");
    await clearStoredGatewayUrl();
    expect(await AsyncStorage.getItem(GATEWAY_STORAGE_KEY)).toBeNull();
    expect(configuredGatewayUrl()).toBeNull();
  });
});
