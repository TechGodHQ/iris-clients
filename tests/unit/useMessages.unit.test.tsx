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
} from "../../src/hooks/useMessages";
import { fetchMessagePage } from "../../src/lib/iris-api";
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
  return { fetchMessagePage: jest.fn(), ApiError };
});

const mockFetchMessagePage =
  fetchMessagePage as jest.MockedFunction<typeof fetchMessagePage>;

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

    expect(mockFetchMessagePage).toHaveBeenCalledWith(THREAD_ID);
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

    expect(mockFetchMessagePage).toHaveBeenNthCalledWith(2, THREAD_ID, "cursor");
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
});
