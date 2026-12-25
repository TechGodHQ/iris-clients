/**
 * Playwright browser integration tests — contacts view (IRISC-15).
 *
 * The exported Expo web UI talks to the same origin at /api through the
 * gateway-shaped loopback fixture, exactly like the tailnet gateway deployment.
 * Navigation is the app's own Threads <-> Contacts switch; the contacts list
 * is served by the fixture's Iris-shaped /api/contacts pager.
 *
 * No production endpoints. No inbox reads or sends. No token is entered.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

import { CONTACTS_ALL, CONTACTS_PAGE1, CONTACTS_PAGE2 } from "./contact-fixtures";

const BASE = "http://127.0.0.1:8090";
const ALLOWED_LOGIN = "shiv@example.invalid";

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

async function openContacts(page: Page) {
  await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
    timeout: 10000,
  });
  await page.locator('[data-testid="contacts-button"]').click();
  await expect(page.locator('[data-testid="contacts-list"]')).toBeVisible({
    timeout: 10000,
  });
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test.describe("Contacts view", () => {
  test("navigates from Threads to Contacts and lists synthetic contacts", async ({
    page,
  }) => {
    await gotoAllowed(page);
    await openContacts(page);

    // The null-display-name contact sorts first and falls back to its source id.
    const first = CONTACTS_PAGE1[0];
    await expect(
      page.locator(`[data-testid="contact-row-${first.id}"]`)
    ).toBeVisible();
    await expect(page.getByText(first.source_id, { exact: true }).first()).toBeVisible();

    // A named contact renders its display name, not the raw source id.
    const named = CONTACTS_PAGE1.find((contact) => contact.display_name !== null);
    if (!named || !named.display_name) throw new Error("fixture has no named contact");
    await expect(
      page.locator(`[data-testid="contact-row-${named.id}"]`)
    ).toBeVisible();
    await expect(
      page.getByText(named.display_name, { exact: true }).first()
    ).toBeVisible();

    // No credentials UI on web; the gateway is the login.
    await expect(page.locator('[data-testid="error-view"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="settings-button"]')).toHaveCount(0);
    await expect(page.locator('input[type="password"]')).toHaveCount(0);
  });

  test("returns from Contacts to Threads", async ({ page }) => {
    await gotoAllowed(page);
    await openContacts(page);

    await page.locator('[data-testid="threads-button"]').click();
    await expect(page.locator('[data-testid="threads-list"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="contacts-list"]')).toHaveCount(0);
  });

  test("calls same-origin /api/contacts and never sends Authorization", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);
    await openContacts(page);

    const calls = await recordedRequests(request);
    const contactCalls = calls.filter((call) => call.url.startsWith("/api/contacts"));
    expect(contactCalls.length).toBeGreaterThan(0);
    for (const call of contactCalls) {
      expect(call.hasAuthorization).toBe(false);
      expect(call.url).not.toContain("token=");
      expect(call.url).not.toContain("Bearer");
    }

    // The contacts request names only the shipped limit parameter.
    const first = new URL(contactCalls[0].url, BASE);
    expect(first.searchParams.get("limit")).toBe("20");
    expect(first.searchParams.get("cursor")).toBeNull();
  });

  test("load more appends exactly the next page and the button disappears", async ({
    page,
    request,
  }) => {
    await gotoAllowed(page);
    await openContacts(page);

    const button = page.locator('[data-testid="load-more-button"]');
    await expect(button).toBeVisible();

    await button.click();

    const lastId = CONTACTS_PAGE2[CONTACTS_PAGE2.length - 1].id;
    await expect(page.locator(`[data-testid="contact-row-${lastId}"]`)).toBeVisible({
      timeout: 10000,
    });

    // The client sent the documented contact-ID cursor exactly once.
    const calls = await recordedRequests(request);
    const cursorCalls = calls.filter(
      (call) => call.url.startsWith("/api/contacts") && /[?&]cursor=/.test(call.url)
    );
    expect(
      cursorCalls.map((call) => new URL(call.url, BASE).searchParams.get("cursor"))
    ).toEqual([CONTACTS_PAGE1[CONTACTS_PAGE1.length - 1].id]);

    // Exact order: next page appended with no duplicate and no skipped row.
    const ids = await page
      .locator('[data-testid^="contact-row-"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(ids).toEqual(CONTACTS_ALL.map((c) => `contact-row-${c.id}`));

    // Short final page means no further cursor and no Load more button.
    await expect(button).toHaveCount(0);
  });
});
