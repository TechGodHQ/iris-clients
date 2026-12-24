import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 30000,
  retries: 0,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:8090",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // Serve the exported static bundle and the same-origin /api surface through
  // the gateway-shaped loopback fixture. No Metro dev server.
  webServer: {
    command: "node tests/browser/gateway-fixture.js",
    url: "http://127.0.0.1:8090/health",
    reuseExistingServer: false,
    timeout: 30000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
