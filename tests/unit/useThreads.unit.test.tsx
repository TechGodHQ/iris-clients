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
  unread = 0
): IrisThread {
  return {
    id,
    source: "gmail",
    provider_instance: "pilot@example.invalid",
    title: id,
    last_message_at: lastMessageAt,
    unread_count: unread,
  };
}

function message(
  threadId: string,
  timestamp: string,
  id: string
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
});
