/**
 * Server-Sent Events client for Iris's `subscribe_events` stream (IRISC-10).
 *
 * Iris emits `event: message` frames at `GET /v1/events` whose `id:` line is
 * an opaque broker replay cursor and whose `data:` line is the unchanged Iris
 * Message JSON. `event: control` frames carry ready/overflow notices and
 * comment lines are heartbeats. Through the gateway the same stream is reached
 * at `<gateway>/api/v1/events` with no client token and optional `thread_id`
 * and `cursor` query parameters.
 *
 * The reader streams the response body with `expo/fetch`, which resolves to
 * the platform streaming fetch on native and to the global fetch on web, so
 * web and Android share this code. `EventSource` is deliberately not used: it
 * is browser-only and cannot carry the gateway-shaped URL on native.
 *
 * The reconnect policy is separated from the transport (`runEventStreamLoop`):
 * a dropped stream reconnects with the retained cursor, and an expired or
 * invalid cursor triggers a full reload before the next connection starts
 * with no cursor.
 */
import type { Message } from "@techgod/iris-client";
import { apiBaseUrl } from "./gateway";
import { resolveStreamingFetch } from "./streaming-fetch";
import { refineMessage, type IrisMessage } from "../types/message";

/** One complete SSE frame: its event type, concatenated data and optional id. */
export interface SseEvent {
  event: string;
  data: string;
  id: string | null;
}

/**
 * Incremental SSE frame parser.
 *
 * Accepts arbitrary chunk boundaries and both CRLF and LF line endings; a
 * frame is dispatched only once its terminating blank line has arrived.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseEvent[] {
    // Hold a trailing CR until the next chunk: it may be the first half of a
    // CRLF pair split across chunks. Normalising it now would turn "...\r" +
    // "\n..." into a false blank line and split the frame there.
    let text = this.buffer + chunk;
    let held = "";
    if (text.endsWith("\r")) {
      held = "\r";
      text = text.slice(0, -1);
    }
    // Normalise the complete sequences on the retained tail as well, so a
    // CRLF split across two chunks becomes one line break, not two.
    text = text.replace(/\r\n?/g, "\n");
    const events: SseEvent[] = [];
    let boundary = text.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = text.slice(0, boundary);
      text = text.slice(boundary + 2);
      const event = parseFrame(frame);
      if (event) events.push(event);
      boundary = text.indexOf("\n\n");
    }
    this.buffer = text + held;
    return events;
  }
}

function parseFrame(frame: string): SseEvent | null {
  let type = "message";
  let id: string | null = null;
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue; // heartbeat/comment
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") type = value;
    else if (field === "data") data.push(value);
    else if (field === "id" && !value.includes("\0")) id = value;
    // `retry:` and unknown fields are ignored.
  }
  if (data.length === 0 && type === "message") return null;
  return { event: type, data: data.join("\n"), id };
}

/** The retained cursor is no longer valid; the caller must reload from scratch. */
export class EventStreamExpiredError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Event stream cursor expired (HTTP ${status})`);
    this.name = "EventStreamExpiredError";
    this.status = status;
  }
}

/** Live events were dropped; reload to close the gap before continuing. */
export class EventStreamOverflowError extends Error {
  constructor() {
    super("Event stream reported a dropped live buffer");
    this.name = "EventStreamOverflowError";
  }
}

/** Transport or protocol failure for one connection attempt. */
export class EventStreamError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "EventStreamError";
    this.status = status;
  }
}

export interface EventStreamHandlers {
  onMessage: (message: IrisMessage) => void;
  onCursor: (cursor: string) => void;
}

export interface OpenEventStreamOptions extends EventStreamHandlers {
  threadId?: string | null;
  cursor?: string | null;
  signal: AbortSignal;
  /** Overridable for tests; defaults to the platform streaming fetch. */
  fetchImpl?: typeof fetch;
  /** Overridable for tests; defaults to the resolved gateway API base. */
  apiBase?: string;
}

/** Build the stream URL: `<apiBase>/v1/events` with optional filters. */
export function eventStreamUrl(
  apiBase: string,
  threadId?: string | null,
  cursor?: string | null
): string {
  const params = new URLSearchParams();
  if (threadId) params.set("thread_id", threadId);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return `${apiBase}/v1/events${query ? `?${query}` : ""}`;
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const payload = (await response.json()) as { error?: unknown };
    return typeof payload.error === "string" ? payload.error : null;
  } catch {
    return null;
  }
}

/**
 * Open one SSE connection and consume frames until the body ends or aborts.
 *
 * Resolves when the stream ends cleanly; throws EventStreamExpiredError when
 * the retained cursor is rejected, and EventStreamError for other failures.
 * Message frames are refined with the same guard as the paged API, so a
 * malformed provider record is skipped rather than reaching the UI.
 */
export async function openEventStream(
  options: OpenEventStreamOptions
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? resolveStreamingFetch();
  const apiBase = options.apiBase ?? apiBaseUrl();
  const response = await fetchImpl(
    eventStreamUrl(apiBase, options.threadId, options.cursor),
    {
      method: "GET",
      headers: { accept: "text/event-stream" },
      signal: options.signal,
    }
  );

  if (response.status === 409) {
    throw new EventStreamExpiredError(409);
  }
  if (response.status === 400) {
    const code = await errorCode(response);
    if (code === "invalid_replay_cursor") {
      throw new EventStreamExpiredError(400);
    }
    throw new EventStreamError(
      `Event stream rejected the request (HTTP 400: ${code ?? "unknown"})`,
      400
    );
  }
  if (!response.ok || !response.body) {
    throw new EventStreamError(
      `Event stream failed with HTTP ${response.status}`,
      response.status
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const event of parser.push(chunk)) {
        handleEvent(event, options);
      }
    }
    for (const event of parser.push(decoder.decode())) {
      handleEvent(event, options);
    }
    completed = true;
  } finally {
    if (!completed) {
      // A terminal frame (event: error / dropped live buffer) or an abort
      // leaves the response body open; cancel it before propagating so the
      // old connection cannot linger beside the next reconnect.
      try {
        await reader.cancel();
      } catch {
        // The body may already be closed or errored; nothing left to cancel.
      }
    }
    reader.releaseLock();
  }
}

function handleEvent(event: SseEvent, handlers: EventStreamHandlers): void {
  if (event.id !== null && event.id.length > 0) {
    // The id is the broker cursor for this frame; retain it before dispatching
    // so a drop immediately after the frame still resumes past it.
    handlers.onCursor(event.id);
  }
  if (event.event === "message") {
    if (!event.data) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return; // malformed frame: skip, cursor already advanced
    }
    let message: IrisMessage;
    try {
      message = refineMessage(parsed as Message);
    } catch {
      return; // invalid record: skip, cursor already advanced
    }
    handlers.onMessage(message);
  } else if (event.event === "control") {
    let kind: unknown;
    try {
      kind = (JSON.parse(event.data) as { kind?: unknown }).kind;
    } catch {
      return;
    }
    if (kind === "inbox_live_buffer_overflow") {
      throw new EventStreamOverflowError();
    }
    // `kind: ready` and unknown control records need no action.
  } else if (event.event === "error") {
    throw new EventStreamError("Iris reported a stream error");
  }
}

/** Mutable cursor shared across reconnect attempts (one per subscription). */
export interface EventLoopCursor {
  current: string | null;
}

export interface EventStreamLoopOptions {
  threadId?: string | null;
  signal: AbortSignal;
  cursor: EventLoopCursor;
  onMessage: (message: IrisMessage) => void;
  /** Full reload after an expired cursor or a dropped live buffer. */
  onReload: () => void;
  /** Overridable for tests. */
  openStream?: (options: OpenEventStreamOptions) => Promise<void>;
  /** Overridable for tests; resolves early when the signal aborts. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}

/** Abortable delay used between reconnect attempts. */
export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/**
 * Keep one subscription alive: consume a connection, then reconnect.
 *
 * - A clean end of stream reconnects after the initial backoff, retaining the
 *   last cursor so no event between connections is lost.
 * - Expired/invalid cursors and dropped live buffers reset the cursor, call
 *   `onReload` (full reload), and reconnect fresh.
 * - Other failures retry with exponential backoff capped at `maxBackoffMs`.
 */
export async function runEventStreamLoop(
  options: EventStreamLoopOptions
): Promise<void> {
  const open = options.openStream ?? openEventStream;
  const wait = options.wait ?? abortableDelay;
  const initialBackoff = options.initialBackoffMs ?? 1_000;
  const maxBackoff = options.maxBackoffMs ?? 15_000;
  let backoff = initialBackoff;

  while (!options.signal.aborted) {
    try {
      await open({
        threadId: options.threadId,
        cursor: options.cursor.current,
        signal: options.signal,
        onMessage: options.onMessage,
        onCursor: (cursor) => {
          options.cursor.current = cursor;
        },
      });
      backoff = initialBackoff; // the connection was healthy until it closed
    } catch (error) {
      if (options.signal.aborted || isAbortError(error)) return;
      if (
        error instanceof EventStreamExpiredError ||
        error instanceof EventStreamOverflowError
      ) {
        options.cursor.current = null;
        options.onReload();
      }
    }
    if (options.signal.aborted) return;
    await wait(backoff, options.signal);
    backoff = Math.min(backoff * 2, maxBackoff);
  }
}
