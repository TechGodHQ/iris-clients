/**
 * Playwright browser acceptance — threads source filter (IRISC-40).
 *
 * Exercises the exported Expo web UI against the same gateway-shaped loopback
 * fixture, using the multi-mailbox dataset from source-fixtures.js: two email
 * instances plus one Telegram instance, a mailbox with no threads and a thread
 * id that exists in two mailboxes. All data is synthetic; no production
 * endpoint, inbox or token is involved.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import {
  ARCHIVE,
  DUAL_THREAD_ID,
  SOURCES,
  TELEGRAM,
  THREADS_BY_SOURCE,
  WORK,
} from "./source-fixtures";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";

interface RecordedRequest {
  method: string;
  url: string;
  authorized: boolean;
  hasTailscaleLogin: boolean;
  body?: string;
}

async function useSourcesDataset(request: APIRequestContext) {
  await request.post(`${BASE}/__fixture/reset`);
  const response = await request.post(`${BASE}/__fixture/dataset`, {
    data: { mode: "sources" },
  });
  expect(response.ok()).toBe(true);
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

function rowIds(page: Page) {
  return page
    .locator('[data-testid^="thread-row-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid") as string));
}

const chip = (page: Page, providerInstance: string) =>
  page.locator(`[data-testid="source-filter-${providerInstance}"]`);

async function selectSource(page: Page, providerInstance: string) {
  await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
    timeout: 10000,
  });
  await chip(page, providerInstance).click();
  await expect(page.locator('[data-testid="active-source-label"]')).toHaveText(
    `Source: ${SOURCES.find((source) => source.id === providerInstance)?.name}`
  );
}

test.beforeEach(async ({ request }) => {
  await useSourcesDataset(request);
});

test.describe("Source picker (IRISC-40)", () => {
  test("lists All and every configured instance grouped by provider type", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);

    await expect(page.locator('[data-testid="active-source-label"]')).toHaveText(
      "Source: All",
      { timeout: 10000 }
    );
    await expect(page.locator('[data-testid="source-filter-all"]')).toHaveCount(1);
    for (const source of SOURCES) {
      await expect(chip(page, source.id)).toHaveCount(1);
    }

    // Grouped by provider type: Email (three instances) then Telegram.
    const groups = await page
      .locator('[data-testid^="source-group-"]')
      .evaluateAll((els) =>
        els.map((el) => ({
          testid: el.getAttribute("data-testid"),
          text: el.textContent,
        }))
      );
    expect(groups).toEqual([
      { testid: "source-group-email", text: "Email" },
      { testid: "source-group-telegram", text: "Telegram" },
    ]);

    // The unfiltered list still holds every source's threads, and its first
    // read carried no provider_instance filter.
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
    const calls = await recordedRequests(request);
    const listCalls = calls.filter((call) => call.url.startsWith("/api/threads"));
    expect(listCalls.length).toBeGreaterThan(0);
    for (const call of listCalls) {
      expect(new URL(call.url, BASE).searchParams.get("provider_instance")).toBeNull();
    }
  });

  test("choosing a mailbox shows only its threads across two pages", async ({ page, request }) => {
    await gotoAllowed(page);
    await selectSource(page, WORK);

    const workThreads = THREADS_BY_SOURCE.get(WORK);
    if (!workThreads) throw new Error("fixture must define Work threads");
    const page1 = workThreads.slice(0, 20);
    const page2 = workThreads.slice(20);

    await expect
      .poll(async () => (await rowIds(page)).length, { timeout: 10000 })
      .toBe(20);
    expect(await rowIds(page)).toEqual(page1.map((t) => `thread-row-${t.id}`));

    await page.locator('[data-testid="load-more-button"]').click();
    await expect
      .poll(async () => (await rowIds(page)).length, { timeout: 10000 })
      .toBe(workThreads.length);

    const ids = await rowIds(page);
    expect(ids).toEqual(workThreads.map((t) => `thread-row-${t.id}`));
    // No Telegram or other mailbox row leaked into the filtered list.
    const telegramIds = new Set(
      (THREADS_BY_SOURCE.get(TELEGRAM) ?? []).map((t) => `thread-row-${t.id}`)
    );
    expect(ids.some((id) => telegramIds.has(id))).toBe(false);

    // Every list read after the selection carried the exact instance.
    const calls = await recordedRequests(request);
    const listCalls = calls.filter((call) => call.url.startsWith("/api/threads"));
    expect(listCalls.length).toBeGreaterThanOrEqual(2);
    // The initial unfiltered read, then every read after the selection.
    expect(new URL(listCalls[0].url, BASE).searchParams.get("provider_instance")).toBeNull();
    for (const call of listCalls.slice(1)) {
      expect(new URL(call.url, BASE).searchParams.get("provider_instance")).toBe(WORK);
    }
  });

  test("a mailbox with no threads still appears and its empty state clears in one tap", async ({
    page,
  }) => {
    await gotoAllowed(page);
    await selectSource(page, ARCHIVE);

    await expect(page.locator('[data-testid="empty-view"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="empty-filter-message"]')).toHaveText(
      "No threads in Archive mail."
    );

    await page.locator('[data-testid="empty-clear-filter"]').click();
    await expect(page.locator('[data-testid="active-source-label"]')).toHaveText(
      "Source: All"
    );
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
  });

  test("opens and replies through the mailbox that was tapped", async ({ page, request }) => {
    await gotoAllowed(page);
    await selectSource(page, WORK);

    await page.locator(`[data-testid="thread-row-${DUAL_THREAD_ID}"]`).click();
    await expect(page.locator('[data-testid="messages-list"]')).toBeVisible({
      timeout: 10000,
    });

    // The route carries the tapped row's instance, and the message read names it.
    const url = new URL(page.url());
    expect(url.pathname).toBe(`/threads/${DUAL_THREAD_ID}`);
    expect(url.searchParams.get("provider_instance")).toBe(WORK);

    await expect(
      page.getByText("Work message 0 #0", { exact: true })
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="messages-list"]').getByText("Shop message 0 #0", {
        exact: true,
      })
    ).toHaveCount(0);

    await page.locator('[data-testid="compose-input"]').fill("Reply via Work mail");
    await page.locator('[data-testid="send-button"]').click();
    await expect(
      page.locator('[data-testid="messages-list"]').getByText("Reply via Work mail", {
        exact: true,
      })
    ).toBeVisible({ timeout: 10000 });

    const calls = await recordedRequests(request);
    const messageCalls = calls.filter((call) =>
      call.url.startsWith(`/api/messages/${DUAL_THREAD_ID}`)
    );
    expect(messageCalls.length).toBeGreaterThanOrEqual(2);
    const gets = messageCalls.filter((call) => call.method === "GET");
    expect(gets.length).toBeGreaterThanOrEqual(1);
    for (const call of gets) {
      expect(new URL(call.url, BASE).searchParams.get("provider_instance")).toBe(WORK);
    }
    const post = messageCalls.find((call) => call.method === "POST");
    if (!post) throw new Error("expected a send request");
    expect(JSON.parse(post.body as string)).toEqual({
      body: "Reply via Work mail",
      provider: WORK,
    });

    // Back returns to the same filtered list.
    await page.locator('[data-testid="back-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="active-source-label"]')).toHaveText(
      "Source: Work mail"
    );
  });

  test("ignores a live message from another source while filtered", async ({ page, request }) => {
    await gotoAllowed(page);
    await selectSource(page, WORK);

    await expect
      .poll(async () => (await recordedRequests(request)).filter((call) => call.url.startsWith("/api/threads")).length, {
        timeout: 10000,
      })
      .toBeGreaterThan(0);

    // Wait for the SSE subscription before emitting so the frame is delivered.
    await expect
      .poll(async () => {
        const response = await request.get(`${BASE}/__fixture/sse-clients`);
        const payload = (await response.json()) as { count: number };
        return payload.count;
      }, { timeout: 10000 })
      .toBeGreaterThan(0);

    const dualRow = page.locator(`[data-testid="thread-row-${DUAL_THREAD_ID}"]`);
    await expect(dualRow).toBeVisible({ timeout: 10000 });
    await expect(
      dualRow.locator(`[data-testid="thread-unread-${DUAL_THREAD_ID}"]`)
    ).toHaveText("1");

    const listCallsBefore = (await recordedRequests(request)).filter((call) =>
      call.url.startsWith("/api/threads")
    ).length;

    // A Shop message for the same thread id must not touch the Work list.
    const shopEmit = await request.post(`${BASE}/__fixture/emit`, {
      data: { thread_id: DUAL_THREAD_ID, provider_instance: "shop@example.invalid" },
    });
    expect(((await shopEmit.json()) as { delivered: number }).delivered).toBe(1);
    await expect(
      dualRow.locator(`[data-testid="thread-unread-${DUAL_THREAD_ID}"]`)
    ).toHaveText("1");
    // Give a spurious page-1 refresh time to show up, then require none.
    await page.waitForTimeout(500);
    const listCallsAfter = (await recordedRequests(request)).filter((call) =>
      call.url.startsWith("/api/threads")
    ).length;
    expect(listCallsAfter).toBe(listCallsBefore);

    // Its own source's event still updates the row and badge.
    const workEmit = await request.post(`${BASE}/__fixture/emit`, {
      data: { thread_id: DUAL_THREAD_ID, provider_instance: WORK },
    });
    expect(((await workEmit.json()) as { delivered: number }).delivered).toBe(1);
    await expect(
      dualRow.locator(`[data-testid="thread-unread-${DUAL_THREAD_ID}"]`)
    ).toHaveText("2", { timeout: 10000 });
  });

  test("stays usable and clear of the top safe area at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoAllowed(page);

    const screen = page.locator('[data-testid="threads-screen"]');
    await expect(screen).toBeVisible({ timeout: 10000 });
    const screenBox = await screen.boundingBox();
    if (!screenBox) throw new Error("screen has no box");
    expect(screenBox.y).toBe(0);
    expect(screenBox.width).toBeLessThanOrEqual(390);

    const strip = page.locator('[data-testid="source-filter"]');
    const stripBox = await strip.boundingBox();
    if (!stripBox) throw new Error("filter strip has no box");
    expect(stripBox.width).toBeLessThanOrEqual(390);

    // The header and the summary line sit above the strip, inside the viewport.
    const headerBox = await page.locator('[data-testid="active-source-label"]').boundingBox();
    if (!headerBox) throw new Error("summary has no box");
    expect(headerBox.y).toBeGreaterThanOrEqual(0);
    expect(headerBox.y).toBeLessThan(stripBox.y);

    // A picker entry beyond the strip's first screen still works on a phone.
    await selectSource(page, TELEGRAM);
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
  });
});

test.describe("Source list failure (IRISC-40)", () => {
  test("keeps the unfiltered list working when sources cannot load", async ({
    page,
    request,
  }) => {
    const scenario = await request.post(`${BASE}/__fixture/providers-scenario`, {
      data: { status: 500 },
    });
    expect(scenario.ok()).toBe(true);

    await gotoAllowed(page);
    await expect(page.locator('[data-testid="source-filter-error"]')).toHaveText(
      "Sources unavailable — showing all threads.",
      { timeout: 10000 }
    );
    // The list still loads unfiltered; the picker is the only degraded part.
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="active-source-label"]')).toHaveText(
      "Source: All"
    );
    await expect
      .poll(async () => (await rowIds(page)).length, { timeout: 10000 })
      .toBe(20);

    const calls = await recordedRequests(request);
    const listCalls = calls.filter((call) => call.url.startsWith("/api/threads"));
    expect(listCalls.length).toBeGreaterThan(0);
    for (const call of listCalls) {
      expect(new URL(call.url, BASE).searchParams.get("provider_instance")).toBeNull();
    }
  });
});
