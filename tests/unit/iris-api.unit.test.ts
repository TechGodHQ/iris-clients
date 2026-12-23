/**
 * Unit tests for iris-api.ts fetchThreadPage under the gateway shape.
 *
 * The client is constructed with the gateway API base only: the generated SDK
 * must receive no token and this app must never add an Authorization header.
 */
import { fetchThreadPage, PAGE_SIZE } from "../../src/lib/iris-api";
import { setGatewayUrlOverride } from "../../src/lib/gateway";
import {
  pageThreads,
  parseThreadCursor,
  THREADS_ALL,
  THREADS_PAGE1,
  THREADS_PAGE2,
  TIE_TIMESTAMP,
} from "../browser/thread-paging";

const mockListThreads = jest.fn();
const mockIrisClient = jest.fn().mockImplementation(() => ({
  listThreads: mockListThreads,
}));

jest.mock("@techgod/iris-client", () => ({
  IrisClient: function IrisClientMock(options: unknown) {
    return mockIrisClient(options);
  },
  ApiError: class ApiError extends Error {
    status: number;
    body: unknown;
    constructor(status: number, body: unknown) {
      super(`HTTP ${status}`);
      this.name = "ApiError";
      this.status = status;
      this.body = body;
    }
  },
}));

const GATEWAY = "https://iris.test.invalid";
const API_BASE = `${GATEWAY}/api`;

// Valid synthetic thread fixture — UUIDs, descending dates
const makeThread = (i: number) => ({
  id: `550e8400-e29b-41d4-a716-${String(i).padStart(12, "0")}`,
  source: "gmail",
  provider_instance: "pilot@example.invalid",
  title: `Thread ${i}`,
  last_message_at: `2026-10-${String(20 - (i % 20)).padStart(2, "0")}T10:00:00Z`,
  unread_count: 0,
});

const PAGE1 = Array.from({ length: PAGE_SIZE }, (_, i) => makeThread(i));

describe("fetchThreadPage", () => {
  beforeEach(() => {
    setGatewayUrlOverride(GATEWAY);
    mockListThreads.mockReset();
    mockIrisClient.mockClear();
  });
  afterEach(() => setGatewayUrlOverride(null));

  it("throws when no gateway is configured", async () => {
    setGatewayUrlOverride(null);
    process.env.EXPO_PUBLIC_GATEWAY_URL = "";
    await expect(fetchThreadPage()).rejects.toThrow("Gateway URL is not configured");
  });

  it("builds the SDK client with the gateway /api base and no token", async () => {
    mockListThreads.mockResolvedValue([]);
    await fetchThreadPage();
    expect(mockIrisClient).toHaveBeenCalledTimes(1);
    const options = mockIrisClient.mock.calls[0][0] as Record<string, unknown>;
    expect(options).toEqual({ baseUrl: API_BASE });
    expect("token" in options).toBe(false);
  });

  it("calls listThreads with limit=PAGE_SIZE and no cursor on first page", async () => {
    mockListThreads.mockResolvedValue([]);
    await fetchThreadPage();
    expect(mockListThreads).toHaveBeenCalledWith({ limit: PAGE_SIZE });
  });

  it("calls listThreads with cursor when provided", async () => {
    mockListThreads.mockResolvedValue([]);
    const cursor = "2026-10-01T00:00:00Z|gmail|some-uuid";
    await fetchThreadPage(cursor);
    expect(mockListThreads).toHaveBeenCalledWith({ limit: PAGE_SIZE, cursor });
  });

  it("returns refined threads from valid records", async () => {
    mockListThreads.mockResolvedValue([makeThread(0)]);
    const page = await fetchThreadPage();
    expect(page.threads).toHaveLength(1);
    expect(page.threads[0].id).toBe(makeThread(0).id);
    expect(page.threads[0].title).toBe("Thread 0");
  });

  it("rejects malformed records without claiming a partial successful page", async () => {
    const bad = { source: "gmail", last_message_at: "2026-10-01T00:00:00Z" };
    mockListThreads.mockResolvedValue([bad, makeThread(1)]);
    await expect(fetchThreadPage()).rejects.toThrow("Invalid thread response");
  });

  it("rejects non-array response with a non-sensitive error", async () => {
    mockListThreads.mockResolvedValue({ error: "private fixture content" });
    await expect(fetchThreadPage()).rejects.toThrow("Invalid thread response");
  });

  it("returns nextCursor=null when fewer than PAGE_SIZE raw items", async () => {
    mockListThreads.mockResolvedValue([makeThread(0)]);
    const page = await fetchThreadPage();
    expect(page.nextCursor).toBeNull();
  });

  it("returns non-null nextCursor when exactly PAGE_SIZE raw items returned", async () => {
    mockListThreads.mockResolvedValue(PAGE1);
    const page = await fetchThreadPage();
    expect(page.nextCursor).not.toBeNull();
    const last = page.threads[page.threads.length - 1];
    // cursor format: last_message_at|source|id
    expect(page.nextCursor).toBe(
      `${last.last_message_at}|${last.source}|${last.id}`
    );
  });

  it("cursor does not contain empty timestamp (NaN protection)", async () => {
    mockListThreads.mockResolvedValue(PAGE1);
    const page = await fetchThreadPage();
    expect(page.nextCursor).not.toContain("||");
  });

  it("propagates ApiError 403 from listThreads", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockListThreads.mockRejectedValue(new ApiError(403, { error: "forbidden" }));
    await expect(fetchThreadPage()).rejects.toMatchObject({ status: 403 });
  });

  it("propagates ApiError 401 from listThreads", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockListThreads.mockRejectedValue(new ApiError(401, { error: "Unauthorized" }));
    await expect(fetchThreadPage()).rejects.toMatchObject({ status: 401 });
  });
});

/**
 * IRISC-19: the emitted cursor must round-trip through the fixture's parser and
 * page the fixture the way Iris's HTTP route does, including timestamp ties.
 * Exercises the documented contract (api/operations.yaml:37-41) rather than a
 * canned response swapped by call count.
 */
describe("fixture cursor contract (IRISC-19)", () => {
  beforeEach(() => setGatewayUrlOverride(GATEWAY));
  afterEach(() => setGatewayUrlOverride(null));

  it("emitted cursor round-trips through the fixture parser to the neighbouring page", async () => {
    mockListThreads.mockResolvedValue(THREADS_PAGE1);
    const page1 = await fetchThreadPage();

    expect(page1.nextCursor).not.toBeNull();
    const cursor = page1.nextCursor as string;
    const parsed = parseThreadCursor(cursor);
    expect(parsed.kind).toBe("compound");
    if (parsed.kind !== "compound") throw new Error("expected a compound cursor");

    const page2 = pageThreads(THREADS_ALL, cursor, PAGE_SIZE);
    expect(page2.status).toBe(200);
    if (page2.status !== 200) throw new Error("expected an accepted cursor");
    expect(page2.threads.map((t) => t.id)).toEqual(THREADS_PAGE2.map((t) => t.id));

    // The neighbouring page neither repeats nor skips the threads tied across
    // the page-1 boundary, and the union is the complete ordered list.
    const ids = [...page1.threads.map((t) => t.id), ...page2.threads.map((t) => t.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(THREADS_ALL.map((t) => t.id));
  });

  it("bare-timestamp cursor across the tie returns a shorter page", () => {
    const bare = pageThreads(THREADS_ALL, TIE_TIMESTAMP, PAGE_SIZE);
    expect(bare.status).toBe(200);
    if (bare.status !== 200) throw new Error("expected a bare timestamp cursor to be accepted");
    // The tied thread that opens page 2 is silently dropped by the bare form.
    expect(bare.threads.map((t) => t.id)).toEqual([THREADS_PAGE2[1].id]);

    const compound = pageThreads(
      THREADS_ALL,
      `${TIE_TIMESTAMP}|${THREADS_PAGE1[THREADS_PAGE1.length - 1].source}|${
        THREADS_PAGE1[THREADS_PAGE1.length - 1].id
      }`,
      PAGE_SIZE
    );
    expect(compound.status).toBe(200);
    if (compound.status !== 200) throw new Error("expected a compound cursor to be accepted");
    expect(compound.threads).toHaveLength(2);
    expect(compound.threads.map((t) => t.id)).toEqual(THREADS_PAGE2.map((t) => t.id));
  });

  it("rejects malformed, wrong-arity, unknown-source and unknown-id cursors", () => {
    const tieThread = THREADS_PAGE1[THREADS_PAGE1.length - 1];
    const cases = [
      "not-a-date", // malformed bare timestamp
      "2026-10-01T10:00:00.000Z|gmail", // wrong arity (2 parts)
      `${TIE_TIMESTAMP}|gmail|${tieThread.id}|extra`, // wrong arity (4 parts)
      `${TIE_TIMESTAMP}|imap|${tieThread.id}`, // unknown source
      `${TIE_TIMESTAMP}|gmail|550e8400-e29b-41d4-a716-0000000000ff`, // unknown id
      `${TIE_TIMESTAMP}|gmail|not-a-uuid`, // malformed id
    ];
    for (const cursor of cases) {
      const result = pageThreads(THREADS_ALL, cursor, PAGE_SIZE);
      expect(result.status).toBe(400);
    }
  });
});
