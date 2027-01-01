/**
 * @jest-environment jsdom
 *
 * Unit tests for applying live Message events to the loaded thread page and
 * the open thread window (IRISC-10): ordering, unread counts, duplicate and
 * cross-thread protection, and the unknown-thread signal that triggers a
 * page-1 refresh for newly created threads.
 */
import {
  applyMessageToThreadList,
  applyLiveMessage,
} from "../../src/lib/live-updates";
import type { IrisThread } from "../../src/types/thread";
import type { IrisMessage } from "../../src/types/message";

const THREAD_A = "550e8400-e29b-41d4-a716-000000000001";
const THREAD_B = "550e8400-e29b-41d4-a716-000000000002";
const THREAD_C = "550e8400-e29b-41d4-a716-000000000003";

function thread(
  id: string,
  lastMessageAt: string,
  unread = 0,
  title = id
): IrisThread {
  return {
    id,
    source: "gmail",
    provider_instance: "pilot@example.invalid",
    title,
    last_message_at: lastMessageAt,
    unread_count: unread,
  };
}

function message(
  threadId: string,
  timestamp: string,
  overrides: Partial<IrisMessage> = {}
): IrisMessage {
  return {
    id: `7c9e6679-7425-40de-944b-00000000000a`,
    threadId,
    source: "gmail",
    senderName: "Pilot Example",
    senderSourceId: "pilot@example.invalid",
    body: "Live message",
    timestamp,
    isOutbound: false,
    kind: "text",
    providerInstance: "pilot@example.invalid",
    ...overrides,
  };
}

describe("applyMessageToThreadList", () => {
  const threads = [
    thread(THREAD_A, "2026-10-20T10:00:00.000Z", 0),
    thread(THREAD_B, "2026-10-19T10:00:00.000Z", 2),
  ];

  it("moves a known thread to the newest position and bumps unread for inbound", () => {
    const next = applyMessageToThreadList(
      threads,
      message(THREAD_B, "2026-12-25T06:00:01.000Z")
    );
    expect(next).not.toBeNull();
    expect(next?.map((t) => t.id)).toEqual([THREAD_B, THREAD_A]);
    expect(next?.[0].last_message_at).toBe("2026-12-25T06:00:01.000Z");
    expect(next?.[0].unread_count).toBe(3);
    expect(next?.[1].unread_count).toBe(0);
  });

  it("reorders outbound events without inflating the unread badge", () => {
    const next = applyMessageToThreadList(
      threads,
      message(THREAD_B, "2026-12-25T06:00:02.000Z", { isOutbound: true })
    );
    expect(next?.map((t) => t.id)).toEqual([THREAD_B, THREAD_A]);
    expect(next?.[0].unread_count).toBe(2);
  });

  it("never moves last_message_at backwards on a replayed older event", () => {
    const next = applyMessageToThreadList(
      threads,
      message(THREAD_A, "2026-10-01T09:00:00.000Z")
    );
    expect(next?.[0].last_message_at).toBe("2026-10-20T10:00:00.000Z");
    // Replayed inbound still counts as one unread arrival (dedupe by id is the
    // hook's job); the ordering premise is what this test locks down.
    expect(next?.map((t) => t.id)).toEqual([THREAD_A, THREAD_B]);
  });

  it("returns null for a thread that is not in the loaded page", () => {
    expect(
      applyMessageToThreadList(
        threads,
        message(THREAD_C, "2026-12-25T06:00:03.000Z")
      )
    ).toBeNull();
  });

  it("does not mutate the input array or rows", () => {
    const before = JSON.stringify(threads);
    applyMessageToThreadList(
      threads,
      message(THREAD_B, "2026-12-25T06:00:04.000Z")
    );
    expect(JSON.stringify(threads)).toBe(before);
  });
});

describe("applyLiveMessage", () => {
  const existing = [
    message(THREAD_A, "2026-12-25T06:00:00.000Z", {
      id: "7c9e6679-7425-40de-944b-000000000001",
      body: "First",
    }),
    message(THREAD_A, "2026-12-25T06:00:02.000Z", {
      id: "7c9e6679-7425-40de-944b-000000000003",
      body: "Third",
    }),
  ];

  it("appends a live message in timestamp order", () => {
    const next = applyLiveMessage(
      existing,
      message(THREAD_A, "2026-12-25T06:00:01.000Z", {
        id: "7c9e6679-7425-40de-944b-000000000002",
        body: "Second",
      }),
      THREAD_A
    );
    expect(next.map((m) => m.body)).toEqual(["First", "Second", "Third"]);
  });

  it("ignores duplicates and messages for another thread", () => {
    const duplicate = applyLiveMessage(existing, existing[0], THREAD_A);
    expect(duplicate).toBe(existing);

    const otherThread = applyLiveMessage(
      existing,
      message(THREAD_B, "2026-12-25T06:00:03.000Z"),
      THREAD_A
    );
    expect(otherThread).toBe(existing);
  });
});
