/**
 * Playwright browser integration tests — gateway-shaped fixture.
 *
 * The exported Expo web UI talks to the same origin at /api, exactly like the
 * tailnet gateway deployment. The loopback fixture
 * (tests/browser/gateway-fixture.js) serves the static bundle and the /api
 * surface, requiring the Tailscale-User-Login header that `tailscale serve`
 * injects in production. The client must never send an Authorization header.
 *
 * No production endpoints. No inbox reads or sends. No token is entered.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import {
  THREADS_ALL,
  THREADS_PAGE1,
  THREADS_PAGE2,
  TIE_TIMESTAMP,
} from "./thread-paging";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";
const WRONG_LOGIN = "eve@example.invalid";

interface RecordedRequest {
  method: string;
  url: string;
  authorized: boolean;
  hasAuthorization: boolean;
  hasTailscaleLogin: boolean;
}

async function resetFixture(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
}

async function setScenario(
  request: APIRequestContext,
  scenario: { status?: number; body?: unknown; malformed?: boolean },
) {
  const response = await request.post(`${BASE}/__fixture/scenario`, { data: scenario });
  expect(response.ok()).toBe(true);
}

async function recordedRequests(request: APIRequestContext): Promise<RecordedRequest[]> {
  const response = await request.get(`${BASE}/__fixture/requests`);
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as { requests: RecordedRequest[] };
  return payload.requests;
}

/** Load the app as an allowed tailnet identity. */
async function gotoAllowed(page: Page) {
  await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
  await page.goto("/");
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

// ---------------------------------------------------------------------------
// Gateway-direct startup — no login screen, no token
// ---------------------------------------------------------------------------

test.describe("Gateway-direct startup", () => {
  test("loads threads immediately with no login or token UI", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });

    await expect(page.locator('[data-testid="login-button"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="endpoint-input"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="token-input"]')).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
    // Settings is native-only; the web build must not offer credential entry.
    await expect(page.locator('[data-testid="settings-button"]')).toHaveCount(0);
  });

  test("calls same-origin /api/threads and never sends Authorization", async ({ page, request }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });

    const calls = await recordedRequests(request);
    const threadCalls = calls.filter((call) => call.url.startsWith("/api/threads"));
    expect(threadCalls.length).toBeGreaterThan(0);
    for (const call of threadCalls) {
      expect(call.hasAuthorization).toBe(false);
    }
    for (const call of calls) {
      expect(call.url).not.toContain("token=");
      expect(call.url).not.toContain("Bearer");
    }
  });

  test("shows thread rows from the gateway fixture", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator(`[data-testid="thread-row-${THREADS_PAGE1[0].id}"]`)).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText("Thread 0", { exact: true })).toBeVisible();
  });

  test("does not store any credential in browser storage", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });
    const local = await page.evaluate(() => JSON.stringify(window.localStorage));
    const session = await page.evaluate(() => JSON.stringify(window.sessionStorage));
    expect(local.toLowerCase()).not.toContain("token");
    expect(session.toLowerCase()).not.toContain("token");
  });

  test("exported bundle contains no token-entry UI", async ({ request }) => {
    const index = await request.get(`${BASE}/`);
    expect(index.ok()).toBe(true);
    const html = await index.text();
    const scripts = Array.from(html.matchAll(/<script[^>]+src="([^"]+)"/g)).map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const src of scripts) {
      const asset = await request.get(`${BASE}${src.startsWith("/") ? src : `/${src}`}`);
      expect(asset.ok()).toBe(true);
      const content = await asset.text();
      expect(content).not.toContain("token-input");
      expect(content).not.toContain("Bearer token is required");
      expect(content).not.toContain("Connect to your Iris instance");
    }
  });
});

// ---------------------------------------------------------------------------
// Gateway error semantics
// ---------------------------------------------------------------------------

test.describe("Gateway errors", () => {
  test("403 shows device-not-allowed message with Retry", async ({ page, request }) => {
    await page.setExtraHTTPHeaders({ "tailscale-user-login": WRONG_LOGIN });
    await page.goto("/");

    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 10000 });
    const message = await page.locator('[data-testid="error-message"]').textContent();
    expect(message).toContain("isn't allowed");
    expect(message).toContain("tailnet");
    await expect(page.locator('[data-testid="retry-button"]')).toBeVisible();
    await expect(page.locator('[data-testid="reconnect-button"]')).toHaveCount(0);

    // Recover with the right tailnet identity.
    await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
    await page.locator('[data-testid="retry-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });
  });

  test("401 shows 'Iris rejected the gateway', not Reconnect", async ({ page, request }) => {
    await setScenario(request, { status: 401 });
    await gotoAllowed(page);

    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="error-message"]')).toHaveText("Iris rejected the gateway.");
    await expect(page.locator('[data-testid="retry-button"]')).toBeVisible();
    await expect(page.locator('[data-testid="reconnect-button"]')).toHaveCount(0);
  });

  test("500 shows generic error and Retry re-fetches", async ({ page, request }) => {
    await setScenario(request, { status: 500 });
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 10000 });

    await setScenario(request, { status: 200 });
    await page.locator('[data-testid="retry-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });
  });

  test("malformed JSON does not produce a broken UI", async ({ page, request }) => {
    await setScenario(request, { malformed: true });
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="error-view"]')).toBeVisible({ timeout: 10000 });
  });

  test("empty array shows empty state", async ({ page, request }) => {
    await setScenario(request, { body: [] });
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="empty-view"]')).toBeVisible({ timeout: 10000 });
  });
});

// ---------------------------------------------------------------------------
// Pagination through the gateway — fixture cursor contract (IRISC-19)
//
// The fixture pages /api/threads the way Iris documents list_threads: a
// compound `<RFC3339>|<source>|<uuid>` cursor, descending order with a stable
// tie-break, honoured limit and a short final page. No canned body is swapped
// by call count here; the only overrides are transport failures.
// ---------------------------------------------------------------------------

test.describe("Pagination — fixture cursor contract", () => {
  const page1Last = THREADS_PAGE1[THREADS_PAGE1.length - 1];
  const EXPECTED_CURSOR = `${page1Last.last_message_at}|${page1Last.source}|${page1Last.id}`;

  const rowIds = (page: Page) =>
    page
      .locator('[data-testid^="thread-row-"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") as string));

  test("load-more button visible when the fixture returns a full page (20)", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="load-more-button"]')).toBeVisible();
  });

  test("no load-more button when the first page is short", async ({ page, request }) => {
    await setScenario(request, { body: THREADS_PAGE2 });
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="load-more-button"]')).toHaveCount(0);
  });

  test("load more appends exactly the next page and the button disappears", async ({ page, request }) => {
    await gotoAllowed(page);
    const button = page.locator('[data-testid="load-more-button"]');
    await expect(button).toBeVisible({ timeout: 10000 });

    await button.click();

    const finalId = THREADS_PAGE2[THREADS_PAGE2.length - 1].id;
    await expect(page.locator(`[data-testid="thread-row-${finalId}"]`)).toBeVisible({
      timeout: 10000,
    });

    // The client sent the documented compound cursor, not an invented shape.
    const calls = await recordedRequests(request);
    const cursorCalls = calls.filter((call) => /[?&]cursor=/.test(call.url));
    expect(cursorCalls.map((call) => new URL(call.url, BASE).searchParams.get("cursor"))).toEqual([
      EXPECTED_CURSOR,
    ]);

    // Exact order: next page appended with no duplicate and no skipped row,
    // including the two threads tied across the page-1 boundary.
    expect(await rowIds(page)).toEqual(THREADS_ALL.map((t) => `thread-row-${t.id}`));

    // Short final page means no further cursor and no Load more button.
    await expect(button).toHaveCount(0);
  });

  test("double click issues one request and keeps rows unique", async ({ page, request }) => {
    await gotoAllowed(page);
    const button = page.locator('[data-testid="load-more-button"]');
    await expect(button).toBeVisible({ timeout: 10000 });

    await button.evaluate((el) => {
      (el as HTMLElement).click();
      (el as HTMLElement).click();
    });

    const finalId = THREADS_PAGE2[THREADS_PAGE2.length - 1].id;
    await expect(page.locator(`[data-testid="thread-row-${finalId}"]`)).toBeVisible({
      timeout: 10000,
    });

    // In-flight guard: the second click must not issue a duplicate cursor request.
    const calls = await recordedRequests(request);
    const cursorCalls = calls.filter((call) => /[?&]cursor=/.test(call.url));
    expect(cursorCalls).toHaveLength(1);
    const ids = await rowIds(page);
    expect(ids.length).toBe(THREADS_ALL.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(THREADS_ALL.map((t) => `thread-row-${t.id}`));
  });

  test("load-more failure preserves rows with an inline error", async ({ page, request }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="load-more-button"]')).toBeVisible({ timeout: 10000 });

    await setScenario(request, { status: 500 });
    await page.locator('[data-testid="load-more-button"]').click();

    // Existing page-1 rows preserved
    await expect(
      page.locator(`[data-testid="thread-row-${THREADS_PAGE1[0].id}"]`)
    ).toBeVisible({ timeout: 5000 });
    // Inline load-more error, not a full-page error
    await expect(page.locator('[data-testid="load-more-error"]')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-testid="error-view"]')).toHaveCount(0);
    expect((await rowIds(page)).length).toBe(THREADS_PAGE1.length);
  });

  test("fixture enforces the documented cursor contract over HTTP", async ({ request }) => {
    const headers = { "tailscale-user-login": ALLOWED_LOGIN };
    const get = (query: string) => request.get(`${BASE}/api/threads${query}`, { headers });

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
