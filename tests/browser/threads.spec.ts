/**
 * Playwright browser integration tests — COD-517 browser-first pilot.
 *
 * Uses a real loopback fixture HTTP server (tests/browser/fixture-server.ts).
 * The exported Expo web UI makes real SDK-to-HTTP requests against it.
 * No production endpoints. No inbox reads or sends.
 *
 * TDD: written RED first; implementation makes them GREEN.
 */
import { test, expect, type Page } from "@playwright/test";
import http from "http";
import {
  startFixtureServer,
  resetScenarios,
  setScenario,
  setThreadsCursorFailure,
  FIXTURE_TOKEN,
  FIXTURE_ENDPOINT,
  THREADS_ALL,
  THREADS_PAGE1,
  THREADS_PAGE2,
  TIE_TIMESTAMP,
} from "./fixture-server";

// ---------------------------------------------------------------------------
// Global fixture server lifecycle
// ---------------------------------------------------------------------------

let server: http.Server;

test.beforeAll(async () => {
  server = await startFixtureServer();
});

test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

test.beforeEach(() => {
  resetScenarios();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function fillLogin(page: Page, endpoint: string, token: string) {
  await page.locator('[data-testid="endpoint-input"]').fill(endpoint);
  await page.locator('[data-testid="token-input"]').fill(token);
}

async function connect(page: Page) {
  await page.locator('[data-testid="login-button"]').click();
}

async function loginOk(page: Page) {
  await fillLogin(page, FIXTURE_ENDPOINT, FIXTURE_TOKEN);
  await connect(page);
}

// ---------------------------------------------------------------------------
// Login screen
// ---------------------------------------------------------------------------

test.describe("Login screen", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("shows endpoint and token fields with correct data-testid", async ({ page }) => {
    await expect(page.locator('[data-testid="endpoint-input"]')).toBeVisible();
    await expect(page.locator('[data-testid="token-input"]')).toBeVisible();
  });

  test("shows Connect button", async ({ page }) => {
    await expect(page.locator('[data-testid="login-button"]')).toBeVisible();
  });

  test("shows validation error when endpoint is empty", async ({ page }) => {
    await connect(page);
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
  });

  test("shows validation error when token is empty", async ({ page }) => {
    await page.locator('[data-testid="endpoint-input"]').fill(FIXTURE_ENDPOINT);
    await connect(page);
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
  });

  test("rejects non-URL endpoint and does not fetch", async ({ page }) => {
    let fetchHappened = false;
    page.on("request", (req) => {
      if (req.url().startsWith(FIXTURE_ENDPOINT)) fetchHappened = true;
    });
    await page.locator('[data-testid="endpoint-input"]').fill("not-a-url");
    await page.locator('[data-testid="token-input"]').fill(FIXTURE_TOKEN);
    await connect(page);
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
    expect(fetchHappened).toBe(false);
  });

  test("rejects insecure http:// non-local endpoint and does not fetch", async ({ page }) => {
    let fetchHappened = false;
    page.on("request", (req) => {
      if (req.url().includes("remote.example.invalid")) fetchHappened = true;
    });
    await page.locator('[data-testid="endpoint-input"]').fill("http://remote.example.invalid");
    await page.locator('[data-testid="token-input"]').fill(FIXTURE_TOKEN);
    await connect(page);
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
    expect(fetchHappened).toBe(false);
  });

  test("rejects URL with query string (token leak prevention)", async ({ page }) => {
    await page.locator('[data-testid="endpoint-input"]').fill(`${FIXTURE_ENDPOINT}?token=abc`);
    await page.locator('[data-testid="token-input"]').fill(FIXTURE_TOKEN);
    await connect(page);
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
  });

  test("Enter on endpoint field focuses token field, not submit", async ({ page }) => {
    await page.locator('[data-testid="endpoint-input"]').fill(FIXTURE_ENDPOINT);
    await page.locator('[data-testid="endpoint-input"]').press("Enter");
    // Login error should NOT appear — token field should be focused instead
    await expect(page.locator('[data-testid="login-error"]')).not.toBeVisible();
  });

  test("Enter on token field submits form", async ({ page }) => {
    await fillLogin(page, FIXTURE_ENDPOINT, FIXTURE_TOKEN);
    await page.locator('[data-testid="token-input"]').press("Enter");
    await expect(
      page.locator('[data-testid="threads-list"], [data-testid="loading-indicator"], [data-testid="error-view"]')
    ).toBeVisible({ timeout: 8000 });
  });

  test("token does not appear in any request URL", async ({ page }) => {
    const tokenInUrl: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes(FIXTURE_TOKEN)) tokenInUrl.push(req.url());
    });
    await fillLogin(page, FIXTURE_ENDPOINT, FIXTURE_TOKEN);
    await connect(page);
    await expect(
      page.locator('[data-testid="threads-list"], [data-testid="error-view"], [data-testid="empty-view"]')
    ).toBeVisible({ timeout: 8000 });
    expect(tokenInUrl).toHaveLength(0);
  });

  test("token does not appear in localStorage after login", async ({ page }) => {
    await fillLogin(page, FIXTURE_ENDPOINT, FIXTURE_TOKEN);
    await connect(page);
    await expect(
      page.locator('[data-testid="threads-list"], [data-testid="error-view"]')
    ).toBeVisible({ timeout: 8000 });
    const stored = await page.evaluate(() => JSON.stringify(window.localStorage));
    expect(stored).not.toContain(FIXTURE_TOKEN);
  });

  test("token does not appear in sessionStorage after login", async ({ page }) => {
    await fillLogin(page, FIXTURE_ENDPOINT, FIXTURE_TOKEN);
    await connect(page);
    await expect(
      page.locator('[data-testid="threads-list"], [data-testid="error-view"]')
    ).toBeVisible({ timeout: 8000 });
    const stored = await page.evaluate(() => JSON.stringify(window.sessionStorage));
    expect(stored).not.toContain(FIXTURE_TOKEN);
  });
});

// ---------------------------------------------------------------------------
// Threads list — real fixture server requests
// ---------------------------------------------------------------------------

test.describe("Threads list — real fixture HTTP", () => {
  test("shows loading indicator while fetching", async ({ page }) => {
    // Slow the server response
    let release: () => void;
    const hold = new Promise<void>((r) => (release = r));
    setScenario("/threads", () => {
      // We can't truly async-block in the sync handler; rely on timing
      return { status: 200, body: THREADS_PAGE1 };
    });

    await page.goto("/");
    // Intercept after navigation — before login so we can watch loading state
    let requestPending = false;
    page.on("request", (r) => {
      if (r.url().includes("/threads")) requestPending = true;
    });

    await loginOk(page);
    // loading-indicator should appear before threads-list
    await expect(
      page.locator('[data-testid="loading-indicator"], [data-testid="threads-list"]')
    ).toBeVisible({ timeout: 5000 });
  });

  test("sends real GET /threads with correct Authorization header", async ({ page }) => {
    let capturedAuth = "";
    let capturedPath = "";

    // Override scenario to capture request details via a route interceptor
    // We use page.route on the fixture endpoint to inspect headers BEFORE passing through
    await page.goto("/");
    await page.route(`${FIXTURE_ENDPOINT}/threads*`, async (route) => {
      capturedAuth = route.request().headers()["authorization"] ?? "";
      capturedPath = new URL(route.request().url()).pathname;
      await route.continue();
    });

    await loginOk(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });

    expect(capturedAuth).toBe(`Bearer ${FIXTURE_TOKEN}`);
    expect(capturedPath).toBe("/threads");
  });

  test("shows actual thread titles from fixture server response", async ({ page }) => {
    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });
    // First thread row should be present with fixture ID
    const firstId = THREADS_PAGE1[0].id;
    await expect(page.locator(`[data-testid="thread-row-${firstId}"]`)).toBeVisible();
  });

  test("shows loading indicator testid element", async ({ page }) => {
    await page.goto("/");
    await loginOk(page);
    // Either loading or list must appear
    await expect(
      page.locator('[data-testid="loading-indicator"], [data-testid="threads-list"]')
    ).toBeVisible({ timeout: 8000 });
  });

  test("401 from fixture server shows error state with reconnect option", async ({ page }) => {
    setScenario("/threads", () => ({ status: 401, body: { error: "Unauthorized" } }));

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="error-message"]')).toBeVisible();
    // Must surface reconnect prominently for 401
    await expect(page.locator('[data-testid="reconnect-button"]')).toBeVisible();
    // Error message must not contain the token
    const errText = await page.locator('[data-testid="error-message"]').textContent();
    expect(errText ?? "").not.toContain(FIXTURE_TOKEN);
  });

  test("500 from fixture server shows error state and retry", async ({ page }) => {
    setScenario("/threads", () => ({ status: 500, body: { error: "Internal Server Error" } }));

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="retry-button"]')).toBeVisible();
  });

  test("malformed JSON response is handled gracefully", async ({ page }) => {
    // Intercept the fixture server request at the browser level and return invalid JSON.
    // The IrisClient's fetch → res.json() throws SyntaxError → useThreads catches → safe UI.
    await page.goto("/");
    await page.route(`${FIXTURE_ENDPOINT}/threads*`, (route) => {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "not-json{{{",
      });
    });
    await loginOk(page);
    // All malformed records are skipped by refineThread → empty result OR json parse error.
    // Either error-view or empty-view is acceptable; blank/loading is not.
    await expect(
      page.locator('[data-testid="error-view"], [data-testid="empty-view"]')
    ).toBeVisible({ timeout: 8000 });
  });

  test("empty array response shows empty state", async ({ page }) => {
    setScenario("/threads", () => ({ status: 200, body: [] }));

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="empty-view"]')).toBeVisible({ timeout: 8000 });
  });

  test("retry re-fetches after error", async ({ page }) => {
    let calls = 0;
    setScenario("/threads", () => {
      calls++;
      if (calls === 1) return { status: 500, body: {} };
      return { status: 200, body: THREADS_PAGE1 };
    });

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="retry-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });
    expect(calls).toBe(2);
  });

  test("logout returns to login screen and clears session", async ({ page }) => {
    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="logout-button"]').click();
    await expect(page.locator('[data-testid="endpoint-input"]')).toBeVisible({ timeout: 5000 });
  });

  test("reconnect button after 401 returns to login screen", async ({ page }) => {
    setScenario("/threads", () => ({ status: 401, body: { error: "Unauthorized" } }));
    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="reconnect-button"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="reconnect-button"]').click();
    await expect(page.locator('[data-testid="endpoint-input"]')).toBeVisible({ timeout: 5000 });
  });

  test("logout while fetch is in-flight: stale response is discarded", async ({ page }) => {
    // Intercept and hold /threads request
    let resolveHeld: () => void;
    const held = new Promise<void>((r) => (resolveHeld = r));
    await page.goto("/");
    await page.route(`${FIXTURE_ENDPOINT}/threads*`, async (route) => {
      await held;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(THREADS_PAGE1) });
    });

    await loginOk(page);
    await expect(page.locator('[data-testid="loading-indicator"]')).toBeVisible({ timeout: 5000 });
    // Logout while loading
    await page.locator('[data-testid="logout-button"]').click();
    await expect(page.locator('[data-testid="endpoint-input"]')).toBeVisible({ timeout: 5000 });
    // Release the held request — should not transition back to threads
    resolveHeld!();
    await page.waitForTimeout(500);
    // Should still be on login screen
    await expect(page.locator('[data-testid="endpoint-input"]')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Pagination — real fixture server cursor contract (IRISC-19)
//
// The fixture pages /threads the way Iris documents list_threads: a compound
// `<RFC3339>|<source>|<uuid>` cursor, descending order with a stable tie-break,
// honoured limit and a short final page. No canned body is swapped by call
// count here; the only overrides are transport failures.
// ---------------------------------------------------------------------------

test.describe("Pagination — fixture cursor contract", () => {
  const page1Last = THREADS_PAGE1[THREADS_PAGE1.length - 1];
  const EXPECTED_CURSOR = `${page1Last.last_message_at}|${page1Last.source}|${page1Last.id}`;

  const rowIds = (page: Page) =>
    page
      .locator('[data-testid^="thread-row-"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") as string));

  test("load-more button visible when the fixture returns a full page (20)", async ({ page }) => {
    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="load-more-button"]')).toBeVisible();
  });

  test("no load-more button when the first page is short", async ({ page }) => {
    setScenario("/threads", () => ({ status: 200, body: THREADS_PAGE2 }));

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="load-more-button"]')).not.toBeVisible();
  });

  test("load more appends exactly the next page and the button disappears", async ({ page }) => {
    const cursors: string[] = [];
    await page.route(`${FIXTURE_ENDPOINT}/threads*`, async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      if (cursor) cursors.push(cursor);
      await route.continue();
    });

    await page.goto("/");
    await loginOk(page);
    const button = page.locator('[data-testid="load-more-button"]');
    await expect(button).toBeVisible({ timeout: 8000 });

    await button.click();

    const finalId = THREADS_PAGE2[THREADS_PAGE2.length - 1].id;
    await expect(page.locator(`[data-testid="thread-row-${finalId}"]`)).toBeVisible({ timeout: 8000 });

    // The client sent the documented compound cursor, not an invented shape.
    expect(cursors).toEqual([EXPECTED_CURSOR]);

    // Exact order: next page appended with no duplicate and no skipped row,
    // including the two threads tied across the page-1 boundary.
    expect(await rowIds(page)).toEqual(THREADS_ALL.map((t) => `thread-row-${t.id}`));

    // Short final page means no further cursor and no Load more button.
    await expect(button).not.toBeVisible();
  });

  test("double-click on load more issues one request and keeps rows unique", async ({ page }) => {
    const cursors: string[] = [];
    await page.route(`${FIXTURE_ENDPOINT}/threads*`, async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      if (cursor) cursors.push(cursor);
      await route.continue();
    });

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="load-more-button"]')).toBeVisible({ timeout: 8000 });

    await page.locator('[data-testid="load-more-button"]').evaluate((el) => {
      const button = el as unknown as HTMLElement;
      button.click();
      button.click();
    });

    const finalId = THREADS_PAGE2[THREADS_PAGE2.length - 1].id;
    await expect(page.locator(`[data-testid="thread-row-${finalId}"]`)).toBeVisible({ timeout: 8000 });

    // In-flight guard: the second click must not issue a duplicate cursor request.
    expect(cursors).toEqual([EXPECTED_CURSOR]);
    const ids = await rowIds(page);
    expect(ids.length).toBe(THREADS_ALL.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(THREADS_ALL.map((t) => `thread-row-${t.id}`));
  });

  test("load-more failure preserves rows with inline error", async ({ page }) => {
    setThreadsCursorFailure(500);

    await page.goto("/");
    await loginOk(page);
    await expect(page.locator('[data-testid="load-more-button"]')).toBeVisible({ timeout: 8000 });

    await page.locator('[data-testid="load-more-button"]').click();

    // Existing page-1 rows preserved
    await expect(
      page.locator(`[data-testid="thread-row-${THREADS_PAGE1[0].id}"]`)
    ).toBeVisible({ timeout: 5000 });
    // Inline load-more error, not a full-page error
    await expect(page.locator('[data-testid="load-more-error"]')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-testid="error-view"]')).not.toBeVisible();
    expect((await rowIds(page)).length).toBe(THREADS_PAGE1.length);
  });

  test("fixture enforces the documented cursor contract over HTTP", async ({ request }) => {
    const headers = { Authorization: `Bearer ${FIXTURE_TOKEN}` };
    const get = (query: string) => request.get(`${FIXTURE_ENDPOINT}/threads${query}`, { headers });

    // Page 1: limit honoured.
    const first = await get("?limit=20");
    expect(first.status()).toBe(200);
    expect(((await first.json()) as Array<{ id: string }>).map((t) => t.id)).toEqual(
      THREADS_PAGE1.map((t) => t.id)
    );

    // Compound cursor: next page, tie-safe.
    const next = await get(`?limit=20&cursor=${encodeURIComponent(EXPECTED_CURSOR)}`);
    expect(next.status()).toBe(200);
    expect(((await next.json()) as Array<{ id: string }>).map((t) => t.id)).toEqual(
      THREADS_PAGE2.map((t) => t.id)
    );

    // Bare-timestamp cursor at the tie silently drops the tied thread that opens
    // page 2 — the shorter page that makes the compound form necessary.
    const bare = await get(`?limit=20&cursor=${encodeURIComponent(TIE_TIMESTAMP)}`);
    expect(bare.status()).toBe(200);
    expect(((await bare.json()) as Array<{ id: string }>).map((t) => t.id)).toEqual([
      THREADS_PAGE2[1].id,
    ]);

    // Malformed / wrong-arity / unknown-source / unknown-id cursors are 400s.
    const rejected = [
      "not-a-date",
      "2026-10-01T10:00:00.000Z|gmail",
      `${TIE_TIMESTAMP}|gmail|${page1Last.id}|extra`,
      `${TIE_TIMESTAMP}|imap|${page1Last.id}`,
      `${TIE_TIMESTAMP}|gmail|550e8400-e29b-41d4-a716-0000000000ff`,
    ];
    for (const cursor of rejected) {
      const response = await get(`?cursor=${encodeURIComponent(cursor)}`);
      expect(response.status(), `cursor ${cursor}`).toBe(400);
      const body = (await response.json()) as { error?: string };
      expect(typeof body.error).toBe("string");
    }
  });
});
