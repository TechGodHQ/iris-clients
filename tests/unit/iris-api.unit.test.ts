/**
 * Unit tests for iris-api.ts fetchThreadPage under the gateway shape.
 *
 * The client is constructed with the gateway API base only: the generated SDK
 * must receive no token and this app must never add an Authorization header.
 */
import {
  fetchMessagePage,
  fetchThreadPage,
  fetchContactPage,
  fetchProviderList,
  sendThreadMessage,
  CONTACT_PAGE_SIZE,
  MESSAGE_PAGE_SIZE,
  PAGE_SIZE,
} from "../../src/lib/iris-api";
import { setGatewayUrlOverride } from "../../src/lib/gateway";
import {
  pageThreads,
  parseThreadCursor,
  THREADS_ALL,
  THREADS_PAGE1,
  THREADS_PAGE2,
  TIE_TIMESTAMP,
} from "../browser/thread-paging";
import {
  pageContacts,
  CONTACTS_ALL,
  CONTACTS_PAGE1,
  CONTACTS_PAGE2,
} from "../browser/contact-fixtures";

const mockListThreads = jest.fn();
const mockListMessages = jest.fn();
const mockListContacts = jest.fn();
const mockListProviders = jest.fn();
const mockSendMessage = jest.fn();
const mockIrisClient = jest.fn().mockImplementation(() => ({
  listThreads: mockListThreads,
  listMessages: mockListMessages,
  listContacts: mockListContacts,
  listProviders: mockListProviders,
  sendMessage: mockSendMessage,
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

/**
 * IRISC-14: message windows use the SDK's listMessages and Iris's exclusive
 * `before` timestamp cursor. The guard rejects malformed records rather than
 * returning a partial page.
 */
describe("fetchMessagePage", () => {
  const THREAD_UUID = "550e8400-e29b-41d4-a716-446655440000";
  const SENDER_UUID = "8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182";

  const makeMessage = (i: number) => ({
    id: `7c9e6679-7425-40de-944b-${String(i).padStart(12, "0")}`,
    thread_id: THREAD_UUID,
    source: "gmail",
    source_id: `synthetic-source-${i}`,
    sender: {
      id: SENDER_UUID,
      source: "gmail",
      provider_instance: "pilot@example.invalid",
      source_id: "pilot@example.invalid",
      display_name: "Pilot Example",
      avatar_url: null,
      metadata: null,
    },
    kind: "text",
    body: `Message ${i}`,
    attachments: [],
    timestamp: `2026-10-25T09:${String(i).padStart(2, "0")}:00Z`,
    is_outbound: i % 2 === 0,
    metadata: null,
  });

  const MESSAGES = Array.from({ length: MESSAGE_PAGE_SIZE }, (_, i) =>
    makeMessage(i)
  );

  beforeEach(() => {
    setGatewayUrlOverride(GATEWAY);
    mockListMessages.mockReset();
    mockIrisClient.mockClear();
  });
  afterEach(() => setGatewayUrlOverride(null));

  it("throws when no gateway is configured", async () => {
    setGatewayUrlOverride(null);
    process.env.EXPO_PUBLIC_GATEWAY_URL = "";
    await expect(fetchMessagePage(THREAD_UUID)).rejects.toThrow(
      "Gateway URL is not configured"
    );
  });

  it("builds the SDK client with the gateway /api base and no token", async () => {
    mockListMessages.mockResolvedValue([]);
    await fetchMessagePage(THREAD_UUID);
    expect(mockIrisClient).toHaveBeenCalledTimes(1);
    const options = mockIrisClient.mock.calls[0][0] as Record<string, unknown>;
    expect(options).toEqual({ baseUrl: API_BASE });
    expect("token" in options).toBe(false);
  });

  it("calls listMessages with thread_id and limit on the first window", async () => {
    mockListMessages.mockResolvedValue([]);
    await fetchMessagePage(THREAD_UUID);
    expect(mockListMessages).toHaveBeenCalledWith({
      thread_id: THREAD_UUID,
      limit: MESSAGE_PAGE_SIZE,
    });
  });

  it("calls listMessages with the before timestamp cursor", async () => {
    mockListMessages.mockResolvedValue([]);
    await fetchMessagePage(THREAD_UUID, "2026-10-25T09:00:00Z");
    expect(mockListMessages).toHaveBeenCalledWith({
      thread_id: THREAD_UUID,
      limit: MESSAGE_PAGE_SIZE,
      before: "2026-10-25T09:00:00Z",
    });
  });

  it("returns refined, oldest-first messages from valid records", async () => {
    mockListMessages.mockResolvedValue([makeMessage(1), makeMessage(0)]);
    const page = await fetchMessagePage(THREAD_UUID);
    expect(page.messages.map((m) => m.id)).toEqual([
      makeMessage(0).id,
      makeMessage(1).id,
    ]);
    expect(page.messages[0].senderName).toBe("Pilot Example");
    expect(page.messages[0].body).toBe("Message 0");
  });

  it("rejects malformed records with a generic error", async () => {
    const bad = { ...makeMessage(0) } as Record<string, unknown>;
    delete bad.timestamp;
    mockListMessages.mockResolvedValue([bad, makeMessage(1)]);
    await expect(fetchMessagePage(THREAD_UUID)).rejects.toThrow(
      "Invalid message response"
    );
  });

  it("rejects a non-array response with a non-sensitive error", async () => {
    mockListMessages.mockResolvedValue({ error: "private fixture content" });
    await expect(fetchMessagePage(THREAD_UUID)).rejects.toThrow(
      "Invalid message response"
    );
  });

  it("returns nextBefore=null when fewer than a full page arrived", async () => {
    mockListMessages.mockResolvedValue([makeMessage(0), makeMessage(1)]);
    const page = await fetchMessagePage(THREAD_UUID);
    expect(page.nextBefore).toBeNull();
  });

  it("returns the oldest timestamp as nextBefore on a full page", async () => {
    mockListMessages.mockResolvedValue(MESSAGES);
    const page = await fetchMessagePage(THREAD_UUID);
    expect(page.nextBefore).toBe(makeMessage(0).timestamp);
    expect(page.messages).toHaveLength(MESSAGE_PAGE_SIZE);
  });

  it("propagates ApiError 403 from listMessages", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockListMessages.mockRejectedValue(
      new ApiError(403, { error: "forbidden" })
    );
    await expect(fetchMessagePage(THREAD_UUID)).rejects.toMatchObject({
      status: 403,
    });
  });
});

/**
 * IRISC-9: sending uses the pinned SDK's sendMessage with thread_id + body and
 * validates the returned Message before it can reach the UI.
 */
describe("sendThreadMessage", () => {
  const THREAD_UUID = "550e8400-e29b-41d4-a716-446655440000";
  const SENDER_UUID = "8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182";

  const sentRecord = (body: string) => ({
    id: "7c9e6679-7425-40de-944b-0000000000aa",
    thread_id: THREAD_UUID,
    source: "gmail",
    source_id: "synthetic-sent-1",
    sender: {
      id: SENDER_UUID,
      source: "gmail",
      provider_instance: "pilot@example.invalid",
      source_id: "pilot@example.invalid",
      display_name: "Pilot Example",
      avatar_url: null,
      metadata: null,
    },
    kind: "text",
    body,
    attachments: [],
    timestamp: "2026-12-25T05:00:01.000Z",
    is_outbound: true,
    metadata: null,
  });

  beforeEach(() => {
    setGatewayUrlOverride(GATEWAY);
    mockSendMessage.mockReset();
    mockIrisClient.mockClear();
  });
  afterEach(() => setGatewayUrlOverride(null));

  it("throws when no gateway is configured", async () => {
    setGatewayUrlOverride(null);
    process.env.EXPO_PUBLIC_GATEWAY_URL = "";
    await expect(sendThreadMessage(THREAD_UUID, "hello")).rejects.toThrow(
      "Gateway URL is not configured"
    );
  });

  it("builds the SDK client with the gateway /api base and no token", async () => {
    mockSendMessage.mockResolvedValue(sentRecord("hello"));
    await sendThreadMessage(THREAD_UUID, "hello");
    expect(mockIrisClient).toHaveBeenCalledTimes(1);
    const options = mockIrisClient.mock.calls[0][0] as Record<string, unknown>;
    expect(options).toEqual({ baseUrl: API_BASE });
    expect("token" in options).toBe(false);
  });

  it("calls sendMessage with exactly thread_id and body", async () => {
    mockSendMessage.mockResolvedValue(sentRecord("hello"));
    await sendThreadMessage(THREAD_UUID, "hello");
    expect(mockSendMessage).toHaveBeenCalledWith({
      thread_id: THREAD_UUID,
      body: "hello",
    });
  });

  it("returns the refined sent message", async () => {
    mockSendMessage.mockResolvedValue(sentRecord("hello there"));
    const sent = await sendThreadMessage(THREAD_UUID, "hello there");
    expect(sent.id).toBe(sentRecord("hello there").id);
    expect(sent.threadId).toBe(THREAD_UUID);
    expect(sent.body).toBe("hello there");
    expect(sent.senderName).toBe("Pilot Example");
    expect(sent.isOutbound).toBe(true);
  });

  it("rejects a malformed sent record with a generic error", async () => {
    const bad = { ...sentRecord("hello") } as Record<string, unknown>;
    delete bad.timestamp;
    mockSendMessage.mockResolvedValue(bad);
    await expect(sendThreadMessage(THREAD_UUID, "hello")).rejects.toThrow(
      "Invalid sent message response"
    );
  });

  it("propagates ApiError 403 from sendMessage for the hook mapping", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockSendMessage.mockRejectedValue(
      new ApiError(403, { error: "forbidden" })
    );
    await expect(sendThreadMessage(THREAD_UUID, "hello")).rejects.toMatchObject({
      status: 403,
    });
  });

  it("propagates a provider 500 as ApiError", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockSendMessage.mockRejectedValue(new ApiError(500, { error: "boom" }));
    await expect(sendThreadMessage(THREAD_UUID, "hello")).rejects.toMatchObject({
      status: 500,
    });
  });
});

/**
 * IRISC-15: contacts use the SDK's listContacts with Iris's contact-ID cursor;
 * the guard rejects malformed records rather than returning a partial page.
 */
describe("fetchContactPage", () => {
  beforeEach(() => {
    setGatewayUrlOverride(GATEWAY);
    mockListContacts.mockReset();
    mockIrisClient.mockClear();
  });
  afterEach(() => setGatewayUrlOverride(null));

  it("throws when no gateway is configured", async () => {
    setGatewayUrlOverride(null);
    process.env.EXPO_PUBLIC_GATEWAY_URL = "";
    await expect(fetchContactPage()).rejects.toThrow("Gateway URL is not configured");
  });

  it("builds the SDK client with the gateway /api base and no token", async () => {
    mockListContacts.mockResolvedValue([]);
    await fetchContactPage();
    expect(mockIrisClient).toHaveBeenCalledTimes(1);
    const options = mockIrisClient.mock.calls[0][0] as Record<string, unknown>;
    expect(options).toEqual({ baseUrl: API_BASE });
    expect("token" in options).toBe(false);
  });

  it("calls listContacts with limit=CONTACT_PAGE_SIZE and no cursor on the first page", async () => {
    mockListContacts.mockResolvedValue([]);
    await fetchContactPage();
    expect(mockListContacts).toHaveBeenCalledWith({ limit: CONTACT_PAGE_SIZE });
  });

  it("calls listContacts with the contact-ID cursor when provided", async () => {
    mockListContacts.mockResolvedValue([]);
    const cursor = CONTACTS_PAGE1[0].id;
    await fetchContactPage(cursor);
    expect(mockListContacts).toHaveBeenCalledWith({
      limit: CONTACT_PAGE_SIZE,
      cursor,
    });
  });

  it("returns refined contacts from valid records", async () => {
    mockListContacts.mockResolvedValue([CONTACTS_PAGE1[0]]);
    const page = await fetchContactPage();
    expect(page.contacts).toHaveLength(1);
    expect(page.contacts[0].id).toBe(CONTACTS_PAGE1[0].id);
    expect(page.contacts[0].displayName).toBe(CONTACTS_PAGE1[0].display_name);
  });

  it("rejects malformed records without claiming a partial successful page", async () => {
    const bad = { ...CONTACTS_PAGE1[0] } as Record<string, unknown>;
    delete bad.source_id;
    mockListContacts.mockResolvedValue([bad, CONTACTS_PAGE1[1]]);
    await expect(fetchContactPage()).rejects.toThrow("Invalid contact response");
  });

  it("rejects a non-array response with a non-sensitive error", async () => {
    mockListContacts.mockResolvedValue({ error: "private fixture content" });
    await expect(fetchContactPage()).rejects.toThrow("Invalid contact response");
  });

  it("returns nextCursor=null on a short page", async () => {
    mockListContacts.mockResolvedValue([CONTACTS_PAGE1[0]]);
    const page = await fetchContactPage();
    expect(page.nextCursor).toBeNull();
  });

  it("returns the last contact id as nextCursor on a full page", async () => {
    mockListContacts.mockResolvedValue(CONTACTS_PAGE1);
    const page = await fetchContactPage();
    expect(page.contacts).toHaveLength(CONTACT_PAGE_SIZE);
    expect(page.nextCursor).toBe(CONTACTS_PAGE1[CONTACTS_PAGE1.length - 1].id);
  });

  it("propagates ApiError 403 from listContacts", async () => {
    const { ApiError } = jest.requireMock("@techgod/iris-client");
    mockListContacts.mockRejectedValue(new ApiError(403, { error: "forbidden" }));
    await expect(fetchContactPage()).rejects.toMatchObject({ status: 403 });
  });
});

/**
 * IRISC-15: the emitted contact-ID cursor round-trips through the fixture
 * pager exactly the way Iris's HTTP route pages contacts, and malformed or
 * unknown UUID cursors are rejected with 400.
 */
describe("fixture contacts cursor contract (IRISC-15)", () => {
  beforeEach(() => setGatewayUrlOverride(GATEWAY));
  afterEach(() => setGatewayUrlOverride(null));

  it("emitted cursor pages the fixture to the neighbouring window", async () => {
    mockListContacts.mockResolvedValue(CONTACTS_PAGE1);
    const page1 = await fetchContactPage();
    expect(page1.nextCursor).not.toBeNull();
    const cursor = page1.nextCursor as string;

    const page2 = pageContacts(CONTACTS_ALL, cursor, CONTACT_PAGE_SIZE);
    expect(page2.status).toBe(200);
    if (page2.status !== 200) throw new Error("expected an accepted cursor");
    expect(page2.contacts.map((c) => c.id)).toEqual(CONTACTS_PAGE2.map((c) => c.id));

    const ids = [
      ...page1.contacts.map((c) => c.id),
      ...page2.contacts.map((c) => c.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(CONTACTS_ALL.map((c) => c.id));
  });

  it("rejects malformed and unknown-id cursors with 400", async () => {
    const cases = [
      "not-a-uuid",
      "550e8400-e29b-41d4-a716-0000000000ff", // well-formed, not a fixture contact
    ];
    for (const cursor of cases) {
      const result = pageContacts(CONTACTS_ALL, cursor, CONTACT_PAGE_SIZE);
      expect(result.status).toBe(400);
    }
  });

  it("orders contacts by display_name (nulls first), source, source_id, id", () => {
    const names = CONTACTS_ALL.map((c) => c.display_name);
    expect(names[0]).toBeNull();
    const seen = names.slice(1);
    const sorted = [...seen].sort();
    expect(seen).toEqual(sorted);
    // The two contacts sharing "Shared Team" tie-break by source: gmail before imap.
    const shared = CONTACTS_ALL.filter((c) => c.display_name === "Shared Team");
    expect(shared.map((c) => c.source)).toEqual(["gmail", "imap"]);
  });
});

/**
 * IRISC-40: the source picker reads listProviders(), and every thread/message
 * read and send carries the exact configured instance so two mailboxes holding
 * one thread id stay distinct.
 */
describe("provider source lists and filters (IRISC-40)", () => {
  beforeEach(() => {
    setGatewayUrlOverride(GATEWAY);
    mockListProviders.mockReset();
    mockListThreads.mockReset();
    mockListMessages.mockReset();
    mockSendMessage.mockReset();
  });
  afterEach(() => setGatewayUrlOverride(null));

  const provider = {
    id: "work@example.invalid",
    name: "Work mail",
    provider_type: "email",
    capabilities: ["send", "attachments"],
  };

  it("returns every configured provider instance from listProviders()", async () => {
    mockListProviders.mockResolvedValue([provider]);
    const providers = await fetchProviderList();
    expect(providers).toEqual([
      {
        id: "work@example.invalid",
        name: "Work mail",
        providerType: "email",
        capabilities: ["send", "attachments"],
      },
    ]);
  });

  it("rejects a malformed provider record instead of showing a partial picker", async () => {
    mockListProviders.mockResolvedValue([{ id: "x", name: "X" }]);
    await expect(fetchProviderList()).rejects.toThrow("Invalid provider response");
  });

  it("rejects a non-array provider response", async () => {
    mockListProviders.mockResolvedValue({ error: "remote detail" });
    await expect(fetchProviderList()).rejects.toThrow("Invalid provider response");
  });

  it("sends provider_instance on the first thread page", async () => {
    mockListThreads.mockResolvedValue([]);
    await fetchThreadPage(undefined, "work@example.invalid");
    expect(mockListThreads).toHaveBeenCalledWith({
      limit: PAGE_SIZE,
      provider_instance: "work@example.invalid",
    });
  });

  it("keeps provider_instance on a cursor page", async () => {
    mockListThreads.mockResolvedValue([]);
    await fetchThreadPage("cursor", "work@example.invalid");
    expect(mockListThreads).toHaveBeenCalledWith({
      limit: PAGE_SIZE,
      cursor: "cursor",
      provider_instance: "work@example.invalid",
    });
  });

  it("sends provider_instance when loading messages", async () => {
    mockListMessages.mockResolvedValue([]);
    await fetchMessagePage("thread-id", "before", "work@example.invalid");
    expect(mockListMessages).toHaveBeenCalledWith({
      thread_id: "thread-id",
      limit: MESSAGE_PAGE_SIZE,
      before: "before",
      provider_instance: "work@example.invalid",
    });
  });

  it("sends the owning provider on a reply", async () => {
    mockSendMessage.mockResolvedValue({
      id: "m",
      thread_id: "thread-id",
      source: "email",
      source_id: "s",
      sender: { id: "c", source: "email", source_id: "c" },
      kind: "text",
      body: "hi",
      attachments: [],
      timestamp: "2026-12-31T00:00:00Z",
      is_outbound: true,
      metadata: null,
      provider_instance: "work@example.invalid",
    });
    await sendThreadMessage("thread-id", "hi", "work@example.invalid");
    expect(mockSendMessage).toHaveBeenCalledWith({
      thread_id: "thread-id",
      body: "hi",
      provider: "work@example.invalid",
    });
  });
});
