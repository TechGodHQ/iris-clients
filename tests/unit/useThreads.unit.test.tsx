/**
 * @jest-environment jsdom
 *
 * Unit tests for the threads hook's live-event application (IRISC-10): every
 * message frame dispatched from one SSE chunk must compose instead of the
 * last one overwriting the earlier ones, and an event for a thread outside the
 * loaded page must still trigger exactly one page-1 refresh.
 */
import { renderHook, act } from "@testing-library/react";
import { useThreads } from "../../src/hooks/useThreads";
import { fetchThreadPage } from "../../src/lib/iris-api";
import {
  getSelectedSource,
  resetSelectedSource,
  setSelectedSource,
} from "../../src/lib/source-filter";
import type { ThreadPage } from "../../src/lib/iris-api";
import type { IrisThread } from "../../src/types/thread";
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
  return { fetchThreadPage: jest.fn(), ApiError };
});

const mockFetchThreadPage =
  fetchThreadPage as jest.MockedFunction<typeof fetchThreadPage>;

const THREAD_A = "550e8400-e29b-41d4-a716-000000000001";
const THREAD_B = "550e8400-e29b-41d4-a716-000000000002";
const THREAD_C = "550e8400-e29b-41d4-a716-000000000003";

function thread(
  id: string,
  lastMessageAt: string,
  unread = 0,
  providerInstance = "pilot@example.invalid"
): IrisThread {
  return {
    id,
    source: "gmail",
    provider_instance: providerInstance,
    title: id,
    last_message_at: lastMessageAt,
    unread_count: unread,
  };
}

function message(
  threadId: string,
  timestamp: string,
  id: string,
  providerInstance = "pilot@example.invalid"
): IrisMessage {
  return {
    id,
    threadId,
    source: "gmail",
    senderName: "Pilot Example",
    senderSourceId: "pilot@example.invalid",
    body: "Live message",
    timestamp,
    isOutbound: false,
    kind: "text",
    providerInstance,
  };
}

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
  mockFetchThreadPage.mockReset();
});

async function loadPage(
  result: { current: ReturnType<typeof useThreads> },
  threads: IrisThread[]
) {
  mockFetchThreadPage.mockResolvedValueOnce({ threads, nextCursor: null });
  await act(async () => {
    await result.current.load();
  });
  expect(result.current.state.status).toBe("loaded");
}

describe("useThreads live events (IRISC-10)", () => {
  it("applies every message in one batch instead of overwriting earlier ones", async () => {
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [
      thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
      thread(THREAD_B, "2026-12-25T05:00:00.000Z"),
    ]);

    const forB = message(THREAD_B, "2026-12-25T06:00:01.000Z", "msg-b1");
    const forA = message(THREAD_A, "2026-12-25T06:00:02.000Z", "msg-a1");
    act(() => {
      // Both frames were dispatched by one SseParser.push() chunk: the two
      // updates must compose, not read the same pre-batch snapshot.
      result.current.applyMessage(forB);
      result.current.applyMessage(forA);
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_A,
      THREAD_B,
    ]);
    expect(result.current.state.threads[0].unread_count).toBe(1);
    expect(result.current.state.threads[1].unread_count).toBe(1);
    expect(result.current.state.threads[1].last_message_at).toBe(
      forB.timestamp
    );
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(1);
  });

  it("merges page 2 into a live-updated list instead of overwriting it", async () => {
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [
        thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        thread(THREAD_B, "2026-12-25T05:00:00.000Z"),
      ],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });

    const pending = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(pending.promise);
    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMore("cursor-2");
    });

    act(() => {
      result.current.applyMessage(
        message(THREAD_A, "2026-12-25T06:10:00.000Z", "msg-live-a")
      );
    });
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0]).toMatchObject({
      id: THREAD_A,
      unread_count: 1,
      last_message_at: "2026-12-25T06:10:00.000Z",
    });

    await act(async () => {
      // The stale page-2 copy of A and the new C must not clobber the live A.
      pending.resolve({
        threads: [
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
          thread(THREAD_C, "2026-12-25T04:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await loadMorePromise;
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_A,
      THREAD_B,
      THREAD_C,
    ]);
    expect(result.current.state.threads[0]).toMatchObject({
      unread_count: 1,
      last_message_at: "2026-12-25T06:10:00.000Z",
    });
    expect(result.current.state.nextCursor).toBeNull();
    expect(result.current.state.loadMoreError).toBeNull();
  });

  it("refreshes page 1 when an event names a thread outside the loaded page", async () => {
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [thread(THREAD_A, "2026-12-25T06:00:00.000Z")]);

    const pending = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(pending.promise);
    act(() => {
      result.current.applyMessage(
        message(THREAD_C, "2026-12-25T06:00:05.000Z", "msg-c1")
      );
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:00:05.000Z"),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await pending.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_C,
      THREAD_A,
    ]);
  });

  it("queues a page-1 refresh for a new thread event during an in-flight loadMore", async () => {
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-25T06:00:00.000Z")],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });

    const page2 = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(page2.promise);
    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMore("cursor-2");
    });

    act(() => {
      result.current.applyMessage(
        message(THREAD_C, "2026-12-25T06:05:00.000Z", "msg-c-live")
      );
    });
    // The refresh is queued behind the pending page, not dropped.
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    await act(async () => {
      page2.resolve({
        threads: [thread(THREAD_B, "2026-12-25T05:00:00.000Z")],
        nextCursor: null,
      });
      await loadMorePromise;
    });
    // The deferred page-1 refresh ran after the page-2 fetch settled.
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(3);
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, undefined);

    await act(async () => {
      refreshed.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:05:00.000Z", 1),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_C,
      THREAD_A,
    ]);

    // The queued event id is covered once the refresh lands: a replay is a no-op.
    act(() => {
      result.current.applyMessage(
        message(THREAD_C, "2026-12-25T06:05:00.000Z", "msg-c-live")
      );
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(3);
  });

  it("keeps a live event for a page-2 thread through an in-flight loadMore", async () => {
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-25T06:00:00.000Z")],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });

    const page2 = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(page2.promise);
    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMore("cursor-2");
    });

    act(() => {
      result.current.applyMessage(
        message(THREAD_B, "2026-12-25T06:10:00.000Z", "msg-b-live")
      );
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    await act(async () => {
      // The page-2 copy of B is stale; the queued refresh must win.
      page2.resolve({
        threads: [thread(THREAD_B, "2026-12-25T05:00:00.000Z")],
        nextCursor: null,
      });
      await loadMorePromise;
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(3);

    await act(async () => {
      refreshed.resolve({
        threads: [
          thread(THREAD_B, "2026-12-25T06:10:00.000Z", 1),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0]).toMatchObject({
      id: THREAD_B,
      unread_count: 1,
      last_message_at: "2026-12-25T06:10:00.000Z",
    });
  });

  it("defers the expired-cursor reload until an in-flight loadMore settles", async () => {
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-25T06:00:00.000Z")],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });

    const page2 = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(page2.promise);
    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMore("cursor-2");
    });

    // onReload (expired cursor) while the page-2 fetch is pending.
    let reloadPromise!: Promise<void>;
    act(() => {
      reloadPromise = result.current.refresh();
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    await act(async () => {
      page2.resolve({
        threads: [thread(THREAD_B, "2026-12-25T05:00:00.000Z")],
        nextCursor: null,
      });
      await loadMorePromise;
    });
    await act(async () => {
      await reloadPromise;
    });
    // The reload was not silently skipped: it ran once the page settled.
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(3);
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, undefined);

    await act(async () => {
      refreshed.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:05:00.000Z"),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_C,
      THREAD_A,
    ]);
  });

  it("refreshes after the initial load when an event arrives while it is pending", async () => {
    const { result } = renderHook(() => useThreads());
    const initial = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(initial.promise);
    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.load();
    });

    act(() => {
      result.current.applyMessage(
        message(THREAD_C, "2026-12-25T06:05:00.000Z", "msg-c-initial")
      );
    });

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    await act(async () => {
      initial.resolve({
        threads: [thread(THREAD_A, "2026-12-25T06:00:00.000Z")],
        nextCursor: null,
      });
      await loadPromise;
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    await act(async () => {
      refreshed.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:05:00.000Z", 1),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_C,
      THREAD_A,
    ]);
  });

  it("keeps a known-thread live event out of an in-flight page-1 refresh snapshot", async () => {
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [
      thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
      thread(THREAD_B, "2026-12-25T05:00:00.000Z"),
    ]);

    const pending = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(pending.promise);
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refresh();
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);

    act(() => {
      // Arrives while the page-1 fetch is pending: the (stale) snapshot that
      // lands next must not erase the newer timestamp or unread badge.
      result.current.applyMessage(
        message(THREAD_A, "2026-12-25T06:10:00.000Z", "msg-a-live-refresh")
      );
    });

    await act(async () => {
      pending.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:05:00.000Z"),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
          thread(THREAD_B, "2026-12-25T05:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshPromise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_A,
      THREAD_C,
      THREAD_B,
    ]);
    expect(result.current.state.threads[0]).toMatchObject({
      id: THREAD_A,
      unread_count: 1,
      last_message_at: "2026-12-25T06:10:00.000Z",
    });

    // The buffered event was marked seen only after it was applied: a replay
    // neither re-increments the badge nor starts another fetch.
    act(() => {
      result.current.applyMessage(
        message(THREAD_A, "2026-12-25T06:10:00.000Z", "msg-a-live-refresh")
      );
    });
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0].unread_count).toBe(1);
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(2);
  });

  it("keeps a known-thread event that lands while a page-1 refresh is queued", async () => {
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-25T06:00:00.000Z")],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });

    const page2 = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(page2.promise);
    let loadMorePromise!: Promise<void>;
    act(() => {
      loadMorePromise = result.current.loadMore("cursor-2");
    });

    // A manual refresh is queued behind the page-2 fetch, then a known-thread
    // event arrives during the queued window.
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refresh();
    });
    act(() => {
      result.current.applyMessage(
        message(THREAD_A, "2026-12-25T06:10:00.000Z", "msg-a-queued")
      );
    });

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    await act(async () => {
      page2.resolve({
        threads: [thread(THREAD_B, "2026-12-25T05:00:00.000Z")],
        nextCursor: null,
      });
      await loadMorePromise;
    });
    await act(async () => {
      await refreshPromise;
    });
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(3);

    await act(async () => {
      refreshed.resolve({
        threads: [
          thread(THREAD_C, "2026-12-25T06:05:00.000Z"),
          thread(THREAD_A, "2026-12-25T06:00:00.000Z"),
        ],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([
      THREAD_A,
      THREAD_C,
    ]);
    expect(result.current.state.threads[0]).toMatchObject({
      id: THREAD_A,
      unread_count: 1,
      last_message_at: "2026-12-25T06:10:00.000Z",
    });
  });
});

/**
 * IRISC-40: choosing a source reloads page 1 under that provider_instance and
 * every later read keeps it; live events from another source never touch a
 * filtered list.
 */
describe("useThreads source filter (IRISC-40)", () => {
  const WORK = "work@example.invalid";
  const SHOP = "shop@example.invalid";

  beforeEach(() => resetSelectedSource());
  afterEach(() => resetSelectedSource());

  it("reloads page 1 with the chosen provider_instance and remembers it", async () => {
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [thread(THREAD_A, "2026-12-31T06:00:00.000Z")]);

    const workThread = thread(THREAD_B, "2026-12-31T05:00:00.000Z", 0, WORK);
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [workThread],
      nextCursor: null,
    });
    await act(async () => {
      result.current.selectSource(WORK);
    });

    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, WORK);
    expect(result.current.source).toBe(WORK);
    expect(getSelectedSource()).toBe(WORK);
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads.map((t) => t.id)).toEqual([THREAD_B]);
  });

  it("keeps the filter on load more and on refresh", async () => {
    setSelectedSource(WORK);
    const { result } = renderHook(() => useThreads());
    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-31T06:00:00.000Z", 0, WORK)],
      nextCursor: "cursor-2",
    });
    await act(async () => {
      await result.current.load();
    });
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, WORK);

    const page2 = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(page2.promise);
    act(() => {
      void result.current.loadMore("cursor-2");
    });
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith("cursor-2", WORK);
    await act(async () => {
      page2.resolve({ threads: [], nextCursor: null });
      await page2.promise;
    });

    mockFetchThreadPage.mockResolvedValueOnce({ threads: [], nextCursor: null });
    await act(async () => {
      await result.current.refresh();
    });
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, WORK);
  });

  it("ignores another source's live event and applies its own", async () => {
    setSelectedSource(WORK);
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [
      thread(THREAD_A, "2026-12-31T06:00:00.000Z", 1, WORK),
    ]);
    const callsBefore = mockFetchThreadPage.mock.calls.length;

    act(() => {
      result.current.applyMessage(
        message(THREAD_A, "2026-12-31T07:00:00.000Z", "shop-event", SHOP)
      );
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0].unread_count).toBe(1);
    expect(result.current.state.threads[0].last_message_at).toBe(
      "2026-12-31T06:00:00.000Z"
    );
    // Ignored, not queued: no refresh for another source's event.
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(callsBefore);

    act(() => {
      result.current.applyMessage(
        message(THREAD_A, "2026-12-31T08:00:00.000Z", "work-event", WORK)
      );
    });
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0].unread_count).toBe(2);
    expect(result.current.state.threads[0].last_message_at).toBe(
      "2026-12-31T08:00:00.000Z"
    );
  });

  it("refreshes the filtered page for an unattributable live event instead of dropping it", async () => {
    setSelectedSource(WORK);
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [
      thread(THREAD_A, "2026-12-31T06:00:00.000Z", 1, WORK),
    ]);
    const callsBefore = mockFetchThreadPage.mock.calls.length;

    const refreshed = deferred<ThreadPage>();
    mockFetchThreadPage.mockReturnValueOnce(refreshed.promise);
    act(() => {
      // The record carries no owning instance: the Message model declares no
      // such field and the optional sender Contact carrier is absent.
      result.current.applyMessage(
        message(THREAD_A, "2026-12-31T07:00:00.000Z", "unattributed-event", "")
      );
    });

    // Not dropped: a filtered page-1 read covers the event.
    expect(mockFetchThreadPage).toHaveBeenCalledTimes(callsBefore + 1);
    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, WORK);

    await act(async () => {
      refreshed.resolve({
        threads: [thread(THREAD_A, "2026-12-31T07:00:00.000Z", 2, WORK)],
        nextCursor: null,
      });
      await refreshed.promise;
      await Promise.resolve();
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.threads[0].unread_count).toBe(2);
    expect(result.current.state.threads[0].last_message_at).toBe(
      "2026-12-31T07:00:00.000Z"
    );
  });

  it("clears back to All with one selection", async () => {
    setSelectedSource(WORK);
    const { result } = renderHook(() => useThreads());
    await loadPage(result, [
      thread(THREAD_A, "2026-12-31T06:00:00.000Z", 0, WORK),
    ]);

    mockFetchThreadPage.mockResolvedValueOnce({
      threads: [thread(THREAD_A, "2026-12-31T06:00:00.000Z")],
      nextCursor: null,
    });
    await act(async () => {
      result.current.selectSource(null);
    });

    expect(mockFetchThreadPage).toHaveBeenLastCalledWith(undefined, undefined);
    expect(result.current.source).toBeNull();
    expect(getSelectedSource()).toBeNull();
  });
});
