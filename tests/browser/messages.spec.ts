/**
 * Playwright browser integration tests — thread view (IRISC-14).
 *
 * Exercises the exported Expo web UI against the same gateway-shaped loopback
 * fixture as threads.spec.ts: open a thread from a pressable row, read its
 * messages oldest-to-newest, load the earlier page through Iris's `before`
 * cursor, and return to the threads list. No production endpoints, no real
 * inbox, no token.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import { THREADS_ALL } from "./thread-paging";
import { MESSAGES_BY_THREAD, MESSAGE_PAGE_SIZE } from "./message-fixtures";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";

interface RecordedRequest {
  method: string;
  url: string;
  authorized: boolean;
  hasAuthorization: boolean;
  hasTailscaleLogin: boolean;
  /** Raw text body recorded for POST /api/messages/<thread_id>. */
  body?: string;
}

async function resetFixture(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
}

async function recordedRequests(
  request: APIRequestContext
): Promise<RecordedRequest[]> {
  const response = await request.get(`${BASE}/__fixture/requests`);
  expect(response.ok()).toBe(true);
  const payload = (await response.json()) as { requests: RecordedRequest[] };
  return payload.requests;
}

async function gotoAllowed(page: Page) {
  await page.setExtraHTTPHeaders({ "tailscale-user-login": ALLOWED_LOGIN });
  await page.goto("/");
}

function rowIds(page: Page) {
  return page
    .locator('[data-testid^="message-row-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") as string));
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test.describe("Thread view", () => {
  test("opens a thread, shows messages, loads earlier ones and returns to the list", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    const thread = THREADS_ALL[0];
    const messages = MESSAGES_BY_THREAD.get(thread.id);
    if (!messages || messages.length <= MESSAGE_PAGE_SIZE) {
      throw new Error("fixture must give thread 0 more than one message page");
    }
    const latestWindow = messages.slice(-MESSAGE_PAGE_SIZE);

    await page.locator(`[data-testid="thread-row-${thread.id}"]`).click();

    await expect(page.locator('[data-testid="messages-list"]')).toBeVisible({
      timeout: 10000,
    });
    // The row opened the thread route with the thread id.
    expect(new URL(page.url()).pathname).toBe(`/threads/${thread.id}`);

    // Oldest-first within the newest window.
    expect(await rowIds(page)).toEqual(
      latestWindow.map((m) => `message-row-${m.id}`)
    );
    await expect(page.getByText("Message 24", { exact: true })).toBeVisible();

    const loadEarlier = page.locator('[data-testid="load-earlier-button"]');
    await expect(loadEarlier).toBeVisible();
    await loadEarlier.click();

    await expect(
      page.locator(`[data-testid="message-row-${messages[0].id}"]`)
    ).toBeVisible({ timeout: 10000 });

    // The rendered window is a contiguous slice of the thread in oldest-first
    // order: no duplicates, no reordering, and the newly loaded oldest row is
    // present. FlatList virtualizes rows, so count the rendered subset rather
    // than requiring every row in the DOM at once.
    const expectedIds = messages.map((m) => `message-row-${m.id}`);
    const renderedIds = await rowIds(page);
    expect(new Set(renderedIds).size).toBe(renderedIds.length);
    expect(renderedIds).toContain(`message-row-${messages[0].id}`);
    const positions = renderedIds.map((id) => expectedIds.indexOf(id));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(renderedIds.length).toBeGreaterThanOrEqual(MESSAGE_PAGE_SIZE);

    // The short earlier page means the start of the thread is reached.
    await expect(loadEarlier).toHaveCount(0);

    // Both message calls went to the SDK's /messages/<thread_id> path, carried
    // the documented `before` timestamp for page 2 and no Authorization header.
    const calls = await recordedRequests(request);
    const messageCalls = calls.filter((call) =>
      call.url.startsWith("/api/messages/")
    );
    expect(messageCalls).toHaveLength(2);
    for (const call of messageCalls) {
      expect(new URL(call.url, BASE).pathname).toBe(
        `/api/messages/${thread.id}`
      );
      expect(call.hasAuthorization).toBe(false);
    }
    const second = new URL(messageCalls[1].url, BASE);
    expect(second.searchParams.get("before")).toBe(latestWindow[0].timestamp);

    // Back returns to the threads list.
    await page.locator('[data-testid="back-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
  });

  test("thread with no messages shows the empty state", async ({ page }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    const emptyThread = THREADS_ALL[1];
    expect(MESSAGES_BY_THREAD.get(emptyThread.id)).toEqual([]);

    await page.locator(`[data-testid="thread-row-${emptyThread.id}"]`).click();
    await expect(page.locator('[data-testid="messages-empty-view"]')).toBeVisible({
      timeout: 10000,
    });

    await page.locator('[data-testid="back-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
  });

  test("sends a text message and sees it in the thread", async ({ page, request }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    const thread = THREADS_ALL[0];
    await page.locator(`[data-testid="thread-row-${thread.id}"]`).click();
    await expect(page.locator('[data-testid="messages-list"]')).toBeVisible({
      timeout: 10000,
    });

    const compose = page.locator('[data-testid="compose-input"]');
    await compose.fill("Reply from the thread view");
    await page.locator('[data-testid="send-button"]').click();

    // The sent message is appended to the visible thread and the box clears.
    const messages = page.locator('[data-testid="messages-list"]');
    await expect(
      messages.getByText("Reply from the thread view", { exact: true })
    ).toBeVisible({ timeout: 10000 });
    await expect(compose).toHaveValue("");

    // The SDK POSTed once to the gateway's messages route with the text body
    // and no Authorization header.
    const calls = await recordedRequests(request);
    const posts = calls.filter(
      (call) =>
        call.method === "POST" &&
        new URL(call.url, BASE).pathname === `/api/messages/${thread.id}`
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].hasAuthorization).toBe(false);
    // The open thread carries its own configured instance (IRISC-40).
    expect(JSON.parse(posts[0].body as string)).toEqual({
      body: "Reply from the thread view",
      provider: thread.provider_instance,
    });
  });

  test("a failed send names the mapped cause and keeps the text until retry succeeds", async ({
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

    const compose = page.locator('[data-testid="compose-input"]');
    const sendError = page.locator('[data-testid="send-error"]');
    const draft = "Reply that needs a cause";

    // Iris 404: thread gone or no reply recipient — specific local text, no
    // remote body, and the typed text stays for retry.
    await request.post(`${BASE}/__fixture/send-scenario`, {
      data: { status: 404 },
    });
    await compose.fill(draft);
    await page.locator('[data-testid="send-button"]').click();
    await expect(sendError).toHaveText(
      "Iris couldn't find this thread or a reply recipient. Refresh and try again."
    );
    await expect(compose).toHaveValue(draft);
    await expect(
      page
        .locator('[data-testid="messages-list"]')
        .getByText(draft, { exact: true })
    ).toHaveCount(0);

    // Iris 5xx: a different specific message; the draft is still kept.
    await request.post(`${BASE}/__fixture/send-scenario`, {
      data: { status: 503 },
    });
    await page.locator('[data-testid="send-button"]').click();
    await expect(sendError).toHaveText(
      "Iris couldn't accept the message right now. Try again in a moment."
    );
    await expect(compose).toHaveValue(draft);

    // Clearing the fixture failure sends the kept draft and clears both.
    await request.post(`${BASE}/__fixture/send-scenario`, { data: {} });
    await page.locator('[data-testid="send-button"]').click();
    await expect(
      page
        .locator('[data-testid="messages-list"]')
        .getByText(draft, { exact: true })
    ).toBeVisible({ timeout: 10000 });
    await expect(compose).toHaveValue("");
    await expect(sendError).toHaveCount(0);
  });

  test("a failed send keeps the typed text for retry", async ({ page, request }) => {
    await gotoAllowed(page);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });

    const thread = THREADS_ALL[0];
    await page.locator(`[data-testid="thread-row-${thread.id}"]`).click();
    await expect(page.locator('[data-testid="messages-list"]')).toBeVisible({
      timeout: 10000,
    });

    await request.post(`${BASE}/__fixture/send-scenario`, {
      data: { status: 500 },
    });

    const compose = page.locator('[data-testid="compose-input"]');
    await compose.fill("Please retry this");
    await page.locator('[data-testid="send-button"]').click();

    await expect(page.locator('[data-testid="send-error"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(compose).toHaveValue("Please retry this");
    await expect(
      page
        .locator('[data-testid="messages-list"]')
        .getByText("Please retry this", { exact: true })
    ).toHaveCount(0);

    // Clear the fixture failure; the preserved draft sends on retry.
    await request.post(`${BASE}/__fixture/send-scenario`, { data: {} });
    await page.locator('[data-testid="send-button"]').click();

    await expect(
      page
        .locator('[data-testid="messages-list"]')
        .getByText("Please retry this", { exact: true })
    ).toBeVisible({ timeout: 10000 });
    await expect(compose).toHaveValue("");
  });
});
