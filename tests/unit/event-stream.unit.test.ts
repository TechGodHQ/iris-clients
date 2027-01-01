/**
 * @jest-environment node
 *
 * Unit tests for the SSE reader and reconnect loop (IRISC-10): frame parsing
 * across chunk boundaries, message refinement and cursor capture, stream URL
 * building, expired-cursor mapping, reconnect with the retained cursor and the
 * expired-cursor full-reload fallback.
 */
import {
  EventStreamExpiredError,
  SseParser,
  eventStreamUrl,
  openEventStream,
  runEventStreamLoop,
  type EventLoopCursor,
  type OpenEventStreamOptions,
} from "../../src/lib/event-stream";
import type { IrisMessage } from "../../src/types/message";

const THREAD_ID = "550e8400-e29b-41d4-a716-446655440000";

const SENDER = {
  id: "8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182",
  source: "gmail",
  display_name: "Pilot Example",
};

function rawMessage(i: number, threadId = THREAD_ID) {
  return {
    id: `7c9e6679-7425-40de-944b-${String(i).padStart(12, "0")}`,
    thread_id: threadId,
    source: "gmail",
    sender: SENDER,
    kind: "text",
    body: `Live ${i}`,
    timestamp: new Date(
      Date.UTC(2026, 11, 25, 6, 0, 0) + i * 1000
    ).toISOString(),
    is_outbound: false,
  };
}

function irisMessage(i: number): IrisMessage {
  return {
    id: rawMessage(i).id,
    threadId: THREAD_ID,
    source: "gmail",
    senderName: "Pilot Example",
    senderSourceId: "pilot@example.invalid",
    body: `Live ${i}`,
    timestamp: rawMessage(i).timestamp,
    isOutbound: false,
    kind: "text",
    providerInstance: "pilot@example.invalid",
  };
}

function frame(message: unknown, cursor: string): string {
  return `event: message\nid: ${cursor}\ndata: ${JSON.stringify(message)}\n\n`;
}

function sseResponse(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("SseParser", () => {
  it("parses CRLF frames split across chunks and ignores heartbeats", () => {
    const parser = new SseParser();
    expect(parser.push(": heartbeat\n\n")).toEqual([]);
    expect(
      parser.push('event: message\r\nid: evt-1\r\ndata: {"a":')
    ).toEqual([]);
    expect(parser.push("1}\r\n\r\n")).toEqual([
      { event: "message", data: '{"a":1}', id: "evt-1" },
    ]);
  });

  it("joins multiple data lines and dispatches several frames per chunk", () => {
    const parser = new SseParser();
    expect(
      parser.push(
        'event: control\ndata: {"kind":"ready"}\n\ndata: line one\ndata: line two\n\n'
      )
    ).toEqual([
      { event: "control", data: '{"kind":"ready"}', id: null },
      { event: "message", data: "line one\nline two", id: null },
    ]);
  });

  it("keeps a CRLF split between CR and LF as one line ending", () => {
    const parser = new SseParser();
    expect(parser.push("id: evt-1\r")).toEqual([]);
    expect(parser.push('\ndata: {"a":1}\r\n\r\n')).toEqual([
      { event: "message", data: '{"a":1}', id: "evt-1" },
    ]);
  });

  it("keeps the event type when a CRLF splits right after `event:`", () => {
    const parser = new SseParser();
    expect(parser.push("event: error\r")).toEqual([]);
    expect(parser.push('\ndata: {"error":"boom"}\r\n\r\n')).toEqual([
      { event: "error", data: '{"error":"boom"}', id: null },
    ]);
  });
});

describe("eventStreamUrl", () => {
  it("builds the gateway path with optional thread and cursor filters", () => {
    expect(eventStreamUrl("http://127.0.0.1:8090/api")).toBe(
      "http://127.0.0.1:8090/api/v1/events"
    );
    expect(
      eventStreamUrl("http://127.0.0.1:8090/api", THREAD_ID, "evt/1")
    ).toBe(
      `http://127.0.0.1:8090/api/v1/events?thread_id=${THREAD_ID}&cursor=evt%2F1`
    );
  });
});

describe("openEventStream", () => {
  it("refines message frames, retains each frame cursor and skips malformed records", async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      sseResponse([
        ": heartbeat\n\n",
        'event: control\ndata: {"kind":"ready"}\n\n',
        frame(rawMessage(1), "evt-7"),
        'event: message\nid: evt-8\ndata: {"id":"broken"}\n\n',
      ])
    );
    const onMessage = jest.fn<void, [IrisMessage]>();
    const onCursor = jest.fn<void, [string]>();
    const controller = new AbortController();

    await openEventStream({
      threadId: THREAD_ID,
      cursor: "evt-6",
      signal: controller.signal,
      fetchImpl: fetchMock as unknown as typeof fetch,
      apiBase: "http://127.0.0.1:8090/api",
      onMessage,
      onCursor,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `http://127.0.0.1:8090/api/v1/events?thread_id=${THREAD_ID}&cursor=evt-6`
    );
    expect(init).toMatchObject({
      method: "GET",
      headers: { accept: "text/event-stream" },
      signal: controller.signal,
    });
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0][0]).toMatchObject({
      id: rawMessage(1).id,
      threadId: THREAD_ID,
      body: "Live 1",
      isOutbound: false,
    });
    // The malformed record is skipped but its cursor is still retained, so a
    // reconnect resumes past the broken frame instead of replaying it.
    expect(onCursor.mock.calls.map(([cursor]) => cursor)).toEqual([
      "evt-7",
      "evt-8",
    ]);
  });

  it("maps an expired cursor (409) and an invalid cursor (400) to EventStreamExpiredError", async () => {
    for (const [status, error] of [
      [409, "replay_cursor_expired"],
      [400, "invalid_replay_cursor"],
    ] as const) {
      const fetchMock = jest
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ error }), { status })
        );
      await expect(
        openEventStream({
          signal: new AbortController().signal,
          fetchImpl: fetchMock as unknown as typeof fetch,
          apiBase: "http://127.0.0.1:8090/api",
          onMessage: jest.fn(),
          onCursor: jest.fn(),
        })
      ).rejects.toBeInstanceOf(EventStreamExpiredError);
    }
  });

  it("rejects non-streaming failures with a transport error", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(new Response("forbidden", { status: 403 }));
    await expect(
      openEventStream({
        signal: new AbortController().signal,
        fetchImpl: fetchMock as unknown as typeof fetch,
        apiBase: "http://127.0.0.1:8090/api",
        onMessage: jest.fn(),
        onCursor: jest.fn(),
      })
    ).rejects.toThrow("Event stream failed with HTTP 403");
  });

  it("cancels the response body when a terminal frame ends the stream", async () => {
    for (const [chunk, message] of [
      [
        'event: error\ndata: {"error":"boom"}\n\n',
        "Iris reported a stream error",
      ],
      [
        'event: control\ndata: {"kind":"inbox_live_buffer_overflow"}\n\n',
        "Event stream reported a dropped live buffer",
      ],
    ] as const) {
      const cancel = jest.fn().mockResolvedValue(undefined);
      const releaseLock = jest.fn();
      const read = jest
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode(chunk),
        })
        .mockResolvedValue({ done: true, value: undefined });
      const response = {
        status: 200,
        ok: true,
        body: { getReader: () => ({ read, cancel, releaseLock }) },
      } as unknown as Response;
      const fetchMock = jest.fn().mockResolvedValue(response);

      await expect(
        openEventStream({
          signal: new AbortController().signal,
          fetchImpl: fetchMock as unknown as typeof fetch,
          apiBase: "http://127.0.0.1:8090/api",
          onMessage: jest.fn(),
          onCursor: jest.fn(),
        })
      ).rejects.toThrow(message);
      // Without the cancel the old HTTP body stays open beside the reconnect
      // attempt, so the connection leaks on every terminal frame.
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(releaseLock).toHaveBeenCalledTimes(1);
    }
  });
});

describe("runEventStreamLoop", () => {
  it("reconnects with the retained cursor after a dropped stream", async () => {
    const controller = new AbortController();
    const cursor: EventLoopCursor = { current: null };
    const offeredCursors: (string | null)[] = [];
    const delivered: string[] = [];

    const openStream = jest.fn(async (options: OpenEventStreamOptions) => {
      offeredCursors.push(options.cursor ?? null);
      if (offeredCursors.length === 1) {
        options.onCursor("evt-1");
        options.onMessage(irisMessage(1));
        return; // server dropped the connection
      }
      options.onCursor("evt-2");
      options.onMessage(irisMessage(2));
      controller.abort();
    });

    await runEventStreamLoop({
      signal: controller.signal,
      cursor,
      onMessage: (message) => delivered.push(message.id),
      onReload: jest.fn(),
      openStream: openStream as unknown as (
        options: OpenEventStreamOptions
      ) => Promise<void>,
      wait: async () => {},
      initialBackoffMs: 1,
    });

    expect(offeredCursors).toEqual([null, "evt-1"]);
    expect(delivered).toEqual([irisMessage(1).id, irisMessage(2).id]);
    expect(cursor.current).toBe("evt-2");
    expect(openStream).toHaveBeenCalledTimes(2);
  });

  it("clears the cursor and calls onReload after replay_cursor_expired", async () => {
    const controller = new AbortController();
    const cursor: EventLoopCursor = { current: "evt-9" };
    const offeredCursors: (string | null)[] = [];
    const onReload = jest.fn();

    const openStream = jest.fn(async (options: OpenEventStreamOptions) => {
      offeredCursors.push(options.cursor ?? null);
      if (offeredCursors.length === 1) {
        throw new EventStreamExpiredError(409);
      }
      controller.abort();
    });

    await runEventStreamLoop({
      signal: controller.signal,
      cursor,
      onMessage: jest.fn(),
      onReload,
      openStream: openStream as unknown as (
        options: OpenEventStreamOptions
      ) => Promise<void>,
      wait: async () => {},
      initialBackoffMs: 1,
    });

    // Reload happened once and the retry started a fresh stream with no cursor.
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(offeredCursors).toEqual(["evt-9", null]);
    expect(cursor.current).toBeNull();
  });

  it("does not connect when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const openStream = jest.fn();
    await runEventStreamLoop({
      signal: controller.signal,
      cursor: { current: null },
      onMessage: jest.fn(),
      onReload: jest.fn(),
      openStream: openStream as unknown as (
        options: OpenEventStreamOptions
      ) => Promise<void>,
    });
    expect(openStream).not.toHaveBeenCalled();
  });
});
