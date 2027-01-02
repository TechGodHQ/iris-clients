/**
 * @jest-environment jsdom
 *
 * Unit tests for the messages hook (IRISC-14): loading / empty / error+retry
 * states, earlier-page loading through `before`, preserved-window errors, the
 * in-flight guard and stale-response protection.
 */
import { renderHook, act } from "@testing-library/react";
import {
  useMessages,
  GENERIC_MESSAGES_ERROR,
  GENERIC_EARLIER_ERROR,
  GENERIC_SEND_ERROR,
  SEND_THREAD_NOT_FOUND_MESSAGE,
  SEND_SERVER_ERROR_MESSAGE,
  SEND_NETWORK_ERROR_MESSAGE,
} from "../../src/hooks/useMessages";
import { GATEWAY_REJECTED_MESSAGE } from "../../src/hooks/useThreads";
import {
  fetchMessagePage,
  sendThreadMessage,
} from "../../src/lib/iris-api";
import type { MessagePage } from "../../src/lib/iris-api";
import type { IrisMessage } from "../../src/types/message";

jest.mock("../../src/lib/iris-api", () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number) {
      super(`HTTP ${status}`);
      this.name = "ApiError";
      this.status = status;
    }
  }
  return { fetchMessagePage: jest.fn(), sendThreadMessage: jest.fn(), ApiError };
});

const mockFetchMessagePage =
  fetchMessagePage as jest.MockedFunction<typeof fetchMessagePage>;
const mockSendThreadMessage =
  sendThreadMessage as jest.MockedFunction<typeof sendThreadMessage>;

const THREAD_ID = "550e8400-e29b-41d4-a716-446655440000";

const makeMessage = (i: number): IrisMessage => ({
  id: `7c9e6679-7425-40de-944b-${String(i).padStart(12, "0")}`,
  threadId: THREAD_ID,
  source: "gmail",
  senderName: "Pilot Example",
  senderSourceId: "pilot@example.invalid",
  body: `Message ${i}`,
  timestamp: new Date(Date.UTC(2026, 9, 25, 9, 0, 0) + i * 60_000).toISOString(),
  isOutbound: i % 2 === 0,
  kind: "text",
  providerInstance: "pilot@example.invalid",
});

const LATEST_WINDOW = Array.from({ length: 20 }, (_, i) => makeMessage(5 + i));
const EARLIER_WINDOW = Array.from({ length: 5 }, (_, i) => makeMessage(i));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockFetchMessagePage.mockReset();
  mockSendThreadMessage.mockReset();
});

describe("useMessages", () => {
  it("starts idle", () => {
    const { result } = renderHook(() => useMessages(THREAD_ID));
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("loads messages: loading -> loaded", async () => {
    const pending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useMessages(THREAD_ID));

    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.load();
    });
    expect(result.current.state).toEqual({ status: "loading" });

    await act(async () => {
      pending.resolve({ messages: LATEST_WINDOW, nextBefore: "cursor" });
      await loadPromise;
    });

    expect(mockFetchMessagePage).toHaveBeenCalledWith(THREAD_ID, undefined, undefined);
    expect(result.current.state).toEqual({
      status: "loaded",
      messages: LATEST_WINDOW,
      nextBefore: "cursor",
      loadEarlierError: null,
    });
  });

  it("shows the empty state for a thread with no messages", async () => {
    mockFetchMessagePage.mockResolvedValue({ messages: [], nextBefore: null });
    const { result } = renderHook(() => useMessages(THREAD_ID));

    await act(async () => {
      await result.current.load();
    });

    expect(result.current.state).toEqual({
      status: "loaded",
      messages: [],
      nextBefore: null,
      loadEarlierError: null,
    });
  });

  it("reports a generic error and recovers on retry", async () => {
    mockFetchMessagePage.mockRejectedValueOnce(new Error("fixture detail"));
    const { result } = renderHook(() => useMessages(THREAD_ID));

    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state).toEqual({
      status: "error",
      message: GENERIC_MESSAGES_ERROR,
    });

    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [makeMessage(0)],
      nextBefore: null,
    });
    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state.status).toBe("loaded");
  });

  it("maps a 403 to the device-not-allowed message", async () => {
    const { ApiError: MockApiError } = jest.requireMock(
      "../../src/lib/iris-api"
    ) as { ApiError: new (status: number) => Error };
    mockFetchMessagePage.mockRejectedValue(new MockApiError(403));
    const { result } = renderHook(() => useMessages(THREAD_ID));

    await act(async () => {
      await result.current.load();
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toContain("isn't allowed");
      expect(result.current.state.message).toContain("tailnet");
    }
  });

  it("loads earlier messages with before and prepends them oldest-first", async () => {
    mockFetchMessagePage
      .mockResolvedValueOnce({ messages: LATEST_WINDOW, nextBefore: "cursor" })
      .mockResolvedValueOnce({ messages: EARLIER_WINDOW, nextBefore: null });
    const { result } = renderHook(() => useMessages(THREAD_ID));

    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state.status).toBe("loaded");
    if (result.current.state.status !== "loaded") return;
    expect(result.current.state.nextBefore).toBe("cursor");

    await act(async () => {
      await result.current.loadEarlier();
    });

    expect(mockFetchMessagePage).toHaveBeenNthCalledWith(2, THREAD_ID, "cursor", undefined);
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.body)).toEqual(
      Array.from({ length: 25 }, (_, i) => `Message ${i}`)
    );
    expect(result.current.state.nextBefore).toBeNull();
  });

  it("preserves the visible window when loading earlier fails", async () => {
    mockFetchMessagePage
      .mockResolvedValueOnce({ messages: LATEST_WINDOW, nextBefore: "cursor" })
      .mockRejectedValueOnce(new Error("fixture detail"));
    const { result } = renderHook(() => useMessages(THREAD_ID));

    await act(async () => {
      await result.current.load();
    });
    await act(async () => {
      await result.current.loadEarlier();
    });

    expect(result.current.state.status).toBe("loaded");
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages).toEqual(LATEST_WINDOW);
    expect(result.current.state.nextBefore).toBe("cursor");
    expect(result.current.state.loadEarlierError).toBe(GENERIC_EARLIER_ERROR);
  });

  it("keeps a live message applied during an in-flight earlier page", async () => {
    const first = makeMessage(1);
    const earlier = makeMessage(0);
    const live = makeMessage(9);

    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [first],
      nextBefore: "cursor",
    });
    const { result } = renderHook(() => useMessages(THREAD_ID));
    await act(async () => {
      await result.current.load();
    });

    const pending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(pending.promise);
    let loadEarlierPromise!: Promise<void>;
    act(() => {
      loadEarlierPromise = result.current.loadEarlier();
    });
    act(() => {
      result.current.applyMessage(live);
    });
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      first.id,
      live.id,
    ]);

    await act(async () => {
      pending.resolve({ messages: [earlier], nextBefore: null });
      await loadEarlierPromise;
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      earlier.id,
      first.id,
      live.id,
    ]);
    expect(result.current.state.nextBefore).toBeNull();
    expect(result.current.state.loadEarlierError).toBeNull();
  });

  it("ignores a second load while one is in flight", async () => {
    const pending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useMessages(THREAD_ID));

    let first!: Promise<void>;
    act(() => {
      first = result.current.load();
      void result.current.load();
    });

    expect(mockFetchMessagePage).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ messages: [], nextBefore: null });
      await first;
      await Promise.resolve();
    });

    // A duplicate full load is covered by the in-flight page; it is not queued.
    expect(mockFetchMessagePage).toHaveBeenCalledTimes(1);
  });

  it("defers the expired-cursor reload until an in-flight earlier page settles", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: LATEST_WINDOW,
      nextBefore: "cursor",
    });
    const { result } = renderHook(() => useMessages(THREAD_ID));
    await act(async () => {
      await result.current.load();
    });

    const earlierPending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(earlierPending.promise);
    let loadEarlierPromise!: Promise<void>;
    act(() => {
      loadEarlierPromise = result.current.loadEarlier();
    });

    // onReload (expired cursor / dropped buffer) while Load earlier is pending.
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = result.current.load();
    });
    // Queued behind the pagination fetch, not silently dropped.
    expect(mockFetchMessagePage).toHaveBeenCalledTimes(2);

    const reloaded = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(reloaded.promise);
    await act(async () => {
      earlierPending.resolve({ messages: EARLIER_WINDOW, nextBefore: null });
      await loadEarlierPromise;
    });
    await act(async () => {
      await reloadPromise;
    });
    // The deferred full reload ran once the earlier page settled.
    expect(mockFetchMessagePage).toHaveBeenCalledTimes(3);
    expect(mockFetchMessagePage).toHaveBeenLastCalledWith(THREAD_ID, undefined, undefined);
    expect(result.current.state).toEqual({ status: "loading" });

    await act(async () => {
      reloaded.resolve({ messages: LATEST_WINDOW, nextBefore: "cursor" });
      await reloaded.promise;
      await Promise.resolve();
    });

    expect(result.current.state).toEqual({
      status: "loaded",
      messages: LATEST_WINDOW,
      nextBefore: "cursor",
      loadEarlierError: null,
    });
  });

  it("ignores a stale response after reset", async () => {
    const pending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useMessages(THREAD_ID));

    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.load();
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.state).toEqual({ status: "idle" });

    await act(async () => {
      pending.resolve({ messages: [makeMessage(0)], nextBefore: null });
      await loadPromise;
    });

    // The resolved stale window must not replace the reset state.
    expect(result.current.state).toEqual({ status: "idle" });
  });

  describe("send (IRISC-9)", () => {
    const makeSentMessage = (i: number): IrisMessage => ({
      id: `9b2c3d4e-5f60-4711-8a9b-${String(i).padStart(12, "0")}`,
      threadId: THREAD_ID,
      source: "gmail",
      senderName: "Pilot Example",
      senderSourceId: "pilot@example.invalid",
      body: `Sent ${i}`,
      providerInstance: "pilot@example.invalid",
      timestamp: new Date(
        Date.UTC(2026, 11, 25, 5, 0, 0) + i * 1000
      ).toISOString(),
      isOutbound: true,
      kind: "text",
    });

    async function loadWindow(result: { current: ReturnType<typeof useMessages> }) {
      mockFetchMessagePage.mockResolvedValueOnce({
        messages: LATEST_WINDOW,
        nextBefore: "cursor",
      });
      await act(async () => {
        await result.current.load();
      });
      expect(result.current.state.status).toBe("loaded");
    }

    it("sends text and appends the returned message oldest-first", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const sent = makeSentMessage(30);
      mockSendThreadMessage.mockResolvedValueOnce(sent);

      let ok = false;
      await act(async () => {
        ok = await result.current.send("A new message");
      });

      expect(ok).toBe(true);
      expect(mockSendThreadMessage).toHaveBeenCalledWith(
        THREAD_ID,
        "A new message",
        undefined
      );
      expect(result.current.sendStatus).toBe("idle");
      expect(result.current.sendError).toBeNull();
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages.map((m) => m.id)).toEqual([
        ...LATEST_WINDOW.map((m) => m.id),
        sent.id,
      ]);
      expect(result.current.state.messages[LATEST_WINDOW.length].body).toBe(
        "Sent 30"
      );
    });

    it("keeps the visible window and reports a generic error on failure", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      mockSendThreadMessage.mockRejectedValueOnce(new Error("fixture detail"));

      let ok = true;
      await act(async () => {
        ok = await result.current.send("will fail");
      });

      expect(ok).toBe(false);
      expect(result.current.sendStatus).toBe("idle");
      expect(result.current.sendError).toBe(GENERIC_SEND_ERROR);
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages).toEqual(LATEST_WINDOW);
    });

    it("allows retry after a failure and clears the error on success", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      mockSendThreadMessage
        .mockRejectedValueOnce(new Error("fixture detail"))
        .mockResolvedValueOnce(makeSentMessage(31));

      let first = true;
      await act(async () => {
        first = await result.current.send("retry me");
      });
      expect(first).toBe(false);
      expect(result.current.sendError).toBe(GENERIC_SEND_ERROR);

      let second = false;
      await act(async () => {
        second = await result.current.send("retry me");
      });
      expect(second).toBe(true);
      expect(result.current.sendError).toBeNull();
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages.map((m) => m.body)).toEqual([
        ...LATEST_WINDOW.map((m) => m.body),
        "Sent 31",
      ]);
    });

    it("ignores a second send while one is in flight", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const pending = deferred<IrisMessage>();
      mockSendThreadMessage.mockReturnValueOnce(pending.promise);

      let first!: Promise<boolean>;
      let second = true;
      act(() => {
        first = result.current.send("first");
        void result.current.send("second").then((value) => {
          second = value;
        });
      });

      expect(mockSendThreadMessage).toHaveBeenCalledTimes(1);
      expect(result.current.sendStatus).toBe("sending");

      await act(async () => {
        pending.resolve(makeSentMessage(32));
        await first;
      });

      expect(second).toBe(false);
      expect(result.current.sendStatus).toBe("idle");
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages.map((m) => m.body)).toContain(
        "Sent 32"
      );
    });

    it("maps a 403 send failure to the device-not-allowed message", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const { ApiError: MockApiError } = jest.requireMock(
        "../../src/lib/iris-api"
      ) as { ApiError: new (status: number) => Error };
      mockSendThreadMessage.mockRejectedValueOnce(new MockApiError(403));

      await act(async () => {
        await result.current.send("blocked");
      });

      expect(result.current.sendError).toContain("isn't allowed");
      expect(result.current.sendError).toContain("tailnet");
    });

    it("maps a 404 send failure to the thread-or-recipient message", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const { ApiError: MockApiError } = jest.requireMock(
        "../../src/lib/iris-api"
      ) as { ApiError: new (status: number) => Error };
      mockSendThreadMessage.mockRejectedValueOnce(new MockApiError(404));

      let ok = true;
      await act(async () => {
        ok = await result.current.send("no such thread");
      });

      expect(ok).toBe(false);
      expect(result.current.sendError).toBe(SEND_THREAD_NOT_FOUND_MESSAGE);
      // The visible window is preserved; the draft stays with the screen.
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages).toEqual(LATEST_WINDOW);
    });

    it("maps a 5xx send failure to the Iris-server message", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const { ApiError: MockApiError } = jest.requireMock(
        "../../src/lib/iris-api"
      ) as { ApiError: new (status: number) => Error };

      for (const status of [500, 503]) {
        mockSendThreadMessage.mockRejectedValueOnce(new MockApiError(status));
        await act(async () => {
          await result.current.send("server trouble");
        });
        expect(result.current.sendError).toBe(SEND_SERVER_ERROR_MESSAGE);
      }
    });

    it("maps a 401 send failure to the gateway-rejected message", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      const { ApiError: MockApiError } = jest.requireMock(
        "../../src/lib/iris-api"
      ) as { ApiError: new (status: number) => Error };
      mockSendThreadMessage.mockRejectedValueOnce(new MockApiError(401));

      await act(async () => {
        await result.current.send("rejected");
      });

      expect(result.current.sendError).toBe(GATEWAY_REJECTED_MESSAGE);
    });

    it("maps a network failure to the Iris-unreachable message", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      await loadWindow(result);

      // fetch rejects with a TypeError when there is no HTTP response at all.
      mockSendThreadMessage.mockRejectedValueOnce(
        new TypeError("Network request failed")
      );

      let ok = true;
      await act(async () => {
        ok = await result.current.send("offline");
      });

      expect(ok).toBe(false);
      expect(result.current.sendError).toBe(SEND_NETWORK_ERROR_MESSAGE);
      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages).toEqual(LATEST_WINDOW);
    });

    it("appends the first message to an empty thread", async () => {
      const { result } = renderHook(() => useMessages(THREAD_ID));
      mockFetchMessagePage.mockResolvedValueOnce({
        messages: [],
        nextBefore: null,
      });
      await act(async () => {
        await result.current.load();
      });

      mockSendThreadMessage.mockResolvedValueOnce(makeSentMessage(33));
      await act(async () => {
        await result.current.send("first message");
      });

      if (result.current.state.status !== "loaded") throw new Error("not loaded");
      expect(result.current.state.messages.map((m) => m.body)).toEqual([
        "Sent 33",
      ]);
      expect(result.current.sendStatus).toBe("idle");
      expect(result.current.sendError).toBeNull();
    });
  });

  it("merges a live message that arrives during an in-flight reload", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [makeMessage(1)],
      nextBefore: "cursor",
    });
    const { result } = renderHook(() => useMessages(THREAD_ID));
    await act(async () => {
      await result.current.load();
    });

    const pending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(pending.promise);
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = result.current.load();
    });
    expect(result.current.state).toEqual({ status: "loading" });

    const live = makeMessage(9);
    act(() => {
      // Arrives while the reload is pending: the retained SSE cursor will not
      // replay it, so the reload must merge it instead of dropping it.
      result.current.applyMessage(live);
    });

    await act(async () => {
      pending.resolve({ messages: [makeMessage(1)], nextBefore: "cursor" });
      await reloadPromise;
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      makeMessage(1).id,
      live.id,
    ]);
  });

  it("merges a live message that arrives while a reload is queued behind an earlier page", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [makeMessage(1), makeMessage(2)],
      nextBefore: "cursor",
    });
    const { result } = renderHook(() => useMessages(THREAD_ID));
    await act(async () => {
      await result.current.load();
    });

    const earlierPending = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(earlierPending.promise);
    let loadEarlierPromise!: Promise<void>;
    act(() => {
      loadEarlierPromise = result.current.loadEarlier();
    });

    // Expired cursor / dropped buffer while Load earlier is pending: the
    // reload is queued, then a live message arrives during the queued window.
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = result.current.load();
    });
    const live = makeMessage(9);
    act(() => {
      result.current.applyMessage(live);
    });

    const reloaded = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(reloaded.promise);
    await act(async () => {
      earlierPending.resolve({ messages: [makeMessage(0)], nextBefore: null });
      await loadEarlierPromise;
    });
    await act(async () => {
      await reloadPromise;
    });
    expect(mockFetchMessagePage).toHaveBeenCalledTimes(3);

    await act(async () => {
      // The stale reload snapshot predates the live message.
      reloaded.resolve({
        messages: [makeMessage(1), makeMessage(2)],
        nextBefore: "cursor",
      });
      await reloaded.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      makeMessage(1).id,
      makeMessage(2).id,
      live.id,
    ]);
  });
});

/**
 * IRISC-40: the open thread's exact configured instance travels with every
 * message read and with a reply, so two mailboxes holding one thread id stay
 * distinct.
 */
describe("useMessages provider instance (IRISC-40)", () => {
  const WORK = "work@example.invalid";

  it("loads and pages messages with provider_instance", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: LATEST_WINDOW,
      nextBefore: "before-cursor",
    });
    const { result } = renderHook(() => useMessages(THREAD_ID, WORK));

    await act(async () => {
      await result.current.load();
    });
    expect(mockFetchMessagePage).toHaveBeenLastCalledWith(
      THREAD_ID,
      undefined,
      WORK
    );

    mockFetchMessagePage.mockResolvedValueOnce({
      messages: EARLIER_WINDOW,
      nextBefore: null,
    });
    await act(async () => {
      await result.current.loadEarlier();
    });
    expect(mockFetchMessagePage).toHaveBeenLastCalledWith(
      THREAD_ID,
      "before-cursor",
      WORK
    );
  });

  it("sends the reply through the same provider", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: LATEST_WINDOW,
      nextBefore: null,
    });
    const { result } = renderHook(() => useMessages(THREAD_ID, WORK));
    await act(async () => {
      await result.current.load();
    });

    const sent = {
      ...makeMessage(40),
      providerInstance: WORK,
      isOutbound: true,
    };
    mockSendThreadMessage.mockResolvedValueOnce(sent);
    let ok = false;
    await act(async () => {
      ok = await result.current.send("Reply text");
    });

    expect(ok).toBe(true);
    expect(mockSendThreadMessage).toHaveBeenCalledWith(
      THREAD_ID,
      "Reply text",
      WORK
    );
  });
});

/**
 * IRISC-40 findings: live events on the open thread are scoped to the tapped
 * instance, and an event without attribution reloads the thread through its
 * filtered read instead of being appended blindly.
 */
describe("useMessages live-event instance scoping (IRISC-40)", () => {
  const WORK = "work@example.invalid";
  const SHOP = "shop@example.invalid";

  it("ignores a live event owned by another instance", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [makeMessage(1)],
      nextBefore: null,
    });
    const { result } = renderHook(() => useMessages(THREAD_ID, WORK));
    await act(async () => {
      await result.current.load();
    });
    const callsBefore = mockFetchMessagePage.mock.calls.length;

    act(() => {
      result.current.applyMessage({
        ...makeMessage(9),
        providerInstance: SHOP,
      });
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      makeMessage(1).id,
    ]);
    // Another mailbox's event must not reload the open thread either.
    expect(mockFetchMessagePage).toHaveBeenCalledTimes(callsBefore);
  });

  it("reloads the filtered window for an unattributable live event", async () => {
    mockFetchMessagePage.mockResolvedValueOnce({
      messages: [makeMessage(1)],
      nextBefore: null,
    });
    const { result } = renderHook(() => useMessages(THREAD_ID, WORK));
    await act(async () => {
      await result.current.load();
    });

    const reload = deferred<MessagePage>();
    mockFetchMessagePage.mockReturnValueOnce(reload.promise);
    act(() => {
      result.current.applyMessage({
        ...makeMessage(9),
        providerInstance: "",
      });
    });

    // The reload names the open thread's instance, not the ambiguous id alone.
    expect(mockFetchMessagePage).toHaveBeenLastCalledWith(
      THREAD_ID,
      undefined,
      WORK
    );

    await act(async () => {
      reload.resolve({
        messages: [makeMessage(1), makeMessage(2)],
        nextBefore: null,
      });
      await reload.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.messages.map((m) => m.id)).toEqual([
      makeMessage(1).id,
      makeMessage(2).id,
    ]);
    // The unattributable event itself was never appended blindly.
    expect(
      result.current.state.messages.some((m) => m.id === makeMessage(9).id)
    ).toBe(false);
  });
});
