/**
 * Playwright browser integration tests — live event-stream updates (IRISC-10).
 *
 * The exported Expo web UI talks to the same-origin /api surface of the
 * gateway-shaped loopback fixture. The fixture now serves a synthetic SSE
 * stream at /api/v1/events (thread filter and opaque cursor included) and can
 * broadcast a message on demand; these tests prove a message appears in the
 * open thread and on the threads list without any page reload, with no
 * Authorization header and no production endpoint.
 */
import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

import { THREADS_ALL } from "./thread-paging";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";

interface RecordedRequest {
  method: string;
  url: string;
  authorized: boolean;
  hasAuthorization: boolean;
  hasTailscaleLogin: boolean;
}

interface SseClient {
  threadId: string | null;
  cursor: string | null;
}

interface EmittedMessage {
  id: string;
  thread_id: string;
  body: string;
  timestamp: string;
  is_outbound: boolean;
}

async function resetFixture(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
}

async function gotoAllowed(page: Page) {
  await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
  await page.goto("/");
}

async function recordedRequests(
  request: APIRequestContext
): Promise<RecordedRequest[]> {
  const response = await request.get(`${BASE}/__fixture/requests`);
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as { requests: RecordedRequest[] };
  return payload.requests;
}

async function sseClients(request: APIRequestContext): Promise<SseClient[]> {
  const response = await request.get(`${BASE}/__fixture/sse-clients`);
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as { clients: SseClient[] };
  return payload.clients;
}

async function emitLiveMessage(
  request: APIRequestContext,
  threadId: string,
  body: string
): Promise<EmittedMessage> {
  const response = await request.post(`${BASE}/__fixture/emit`, {
    data: { thread_id: threadId, body },
  });
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as {
    delivered: number;
    message: EmittedMessage;
  };
  expect(payload.delivered).toBeGreaterThanOrEqual(1);
  return payload.message;
}

async function markNoReload(page: Page) {
  // A marker that only survives if the page is never reloaded/navigated.
  await page.evaluate(() => {
    (window as unknown as { __irisNoReload?: boolean }).__irisNoReload = true;
  });
}

async function expectNoReload(page: Page) {
  const survived = await page.evaluate(
    () => (window as unknown as { __irisNoReload?: boolean }).__irisNoReload === true
  );
  expect(survived).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test.describe("Live event-stream updates", () => {
  test("a new message appears in the open thread without reload", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    const thread = THREADS_ALL[0];
    await page.locator(`[data-testid="thread-row-${thread.id}"]`).click();
    await expect(page.locator('[data-testid="messages-list"]')).toBeVisible({
      timeout: 10000,
    });
    await markNoReload(page);

    // Wait for the thread-filtered subscription before emitting so the event
    // cannot be broadcast before the client is listening.
    await expect
      .poll(
        async () =>
          (await sseClients(request)).filter(
            (client) => client.threadId === thread.id
          ).length,
        { timeout: 10000 }
      )
      .toBeGreaterThanOrEqual(1);

    const live = await emitLiveMessage(
      request,
      thread.id,
      "Live message without reload"
    );

    await expect(
      page.locator(`[data-testid="message-row-${live.id}"]`)
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByText("Live message without reload", { exact: true })
    ).toBeVisible();
    await expectNoReload(page);

    // The manual fallback control is present.
    await expect(
      page.locator('[data-testid="refresh-thread-button"]')
    ).toBeVisible();

    // The stream was requested through the gateway path with the thread
    // filter and never carried an Authorization header.
    const calls = await recordedRequests(request);
    const streamCalls = calls.filter(
      (call) => new URL(call.url, BASE).pathname === "/api/v1/events"
    );
    expect(streamCalls.length).toBeGreaterThanOrEqual(1);
    expect(
      streamCalls.some(
        (call) =>
          new URL(call.url, BASE).searchParams.get("thread_id") === thread.id
      )
    ).toBe(true);
    for (const call of streamCalls) {
      expect(call.hasAuthorization).toBe(false);
      expect(call.url).not.toContain("token=");
    }
    for (const call of calls) {
      expect(call.url).not.toContain("Bearer");
    }
  });

  test("a live message reorders the thread list and updates unread without reload", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    // Thread 5 starts below thread 0 with no unread badge in the fixture.
    const thread = THREADS_ALL[5];
    await expect(
      page.locator(`[data-testid="thread-row-${thread.id}"]`)
    ).toBeVisible();
    await markNoReload(page);

    await expect
      .poll(
        async () =>
          (await sseClients(request)).filter(
            (client) => client.threadId === null
          ).length,
        { timeout: 10000 }
      )
      .toBeGreaterThanOrEqual(1);

    await emitLiveMessage(request, thread.id, "Thread list live update");

    // The row moves to the top and shows one unread.
    await expect
      .poll(async () => {
        const first = page.locator('[data-testid^="thread-row-"]').first();
        return first.getAttribute("data-testid");
      })
      .toBe(`thread-row-${thread.id}`);
    await expect(
      page.locator(
        `[data-testid="thread-row-${thread.id}"] [aria-label="1 unread"]`
      )
    ).toBeVisible();
    await expectNoReload(page);

    // The manual Refresh control performs a fresh first-page request.
    const before = (await recordedRequests(request)).filter(
      (call) => new URL(call.url, BASE).pathname === "/api/threads"
    ).length;
    await page.locator('[data-testid="refresh-button"]').click();
    await expect
      .poll(async () => {
        const calls = await recordedRequests(request);
        return calls.filter(
          (call) => new URL(call.url, BASE).pathname === "/api/threads"
        ).length;
      })
      .toBeGreaterThan(before);
  });
});
