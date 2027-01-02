/**
 * Messages hook for one thread (IRISC-14).
 *
 * Mirrors the threads list's shape: a generation counter so a stale response
 * from a previous load/thread can never land in state, an in-flight guard so a
 * double tap issues one request, and the same gateway error semantics.
 *
 * Messages are displayed oldest-to-newest. Earlier pages are requested with
 * Iris's exclusive `before` timestamp cursor and prepended, deduplicated by id.
 */
import { useState, useCallback, useRef, useEffect } from "react";
import {
  fetchMessagePage,
  sendThreadMessage,
  ApiError,
  type MessagePage,
} from "../lib/iris-api";
import type { IrisMessage } from "../types/message";
import { applyLiveMessage } from "../lib/live-updates";
import {
  DEVICE_NOT_ALLOWED_MESSAGE,
  GATEWAY_REJECTED_MESSAGE,
} from "./useThreads";

export type MessagesState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "loaded";
      messages: IrisMessage[];
      nextBefore: string | null;
      loadEarlierError: string | null;
    }
  | { status: "error"; message: string };

export const GENERIC_MESSAGES_ERROR = "Failed to load messages";
export const GENERIC_EARLIER_ERROR = "Failed to load earlier messages";
export const GENERIC_SEND_ERROR = "Failed to send message";
/** Iris 404 on send: the thread is gone or has no reply recipient. */
export const SEND_THREAD_NOT_FOUND_MESSAGE =
  "Iris couldn't find this thread or a reply recipient. Refresh and try again.";
/** Iris 5xx on send: the provider failed while accepting the message. */
export const SEND_SERVER_ERROR_MESSAGE =
  "Iris couldn't accept the message right now. Try again in a moment.";
/** No HTTP response at all: fetch rejected before Iris answered. */
export const SEND_NETWORK_ERROR_MESSAGE =
  "Can't reach Iris. Check your connection and try again.";

export function describeMessageError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_MESSAGES_ERROR;
}

export function describeEarlierError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_EARLIER_ERROR;
}

export function describeSendError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
    if (err.status === 404) return SEND_THREAD_NOT_FOUND_MESSAGE;
    if (err.status >= 500 && err.status <= 599) {
      return SEND_SERVER_ERROR_MESSAGE;
    }
  }
  // fetch rejects with a TypeError when no HTTP response exists (offline,
  // DNS failure, connection reset) — distinct from Iris answering an error.
  if (err instanceof TypeError) return SEND_NETWORK_ERROR_MESSAGE;
  return GENERIC_SEND_ERROR;
}

export type SendStatus = "idle" | "sending";

function timestampMs(message: IrisMessage): number {
  return new Date(message.timestamp).getTime();
}

/** Oldest-first, stable on id — the order Iris documents for a message window. */
function sortMessages(messages: IrisMessage[]): IrisMessage[] {
  return [...messages].sort(
    (a, b) =>
      timestampMs(a) - timestampMs(b) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

export function useMessages(threadId: string, providerInstance?: string) {
  // The exact configured instance the open thread belongs to (IRISC-40). It is
  // sent on load and on reply so a thread id held by two mailboxes is read and
  // answered through the one that was tapped.
  const provider =
    typeof providerInstance === "string" && providerInstance.length > 0
      ? providerInstance
      : undefined;
  const [state, setState] = useState<MessagesState>({ status: "idle" });
  const [sendStatus, setSendStatus] = useState<SendStatus>("idle");
  const [sendError, setSendError] = useState<string | null>(null);
  // Generation counter: incremented on each load/reset so stale callbacks ignore results.
  const genRef = useRef(0);
  // In-flight guard: true while any fetch is running.
  const inflightRef = useRef(false);
  // Which fetch owns the in-flight slot: a reload may be safely dropped behind
  // another full load (same page), but must be deferred behind a pagination
  // fetch so an expired-cursor reload is never silently skipped.
  const inflightKindRef = useRef<"load" | "loadEarlier" | null>(null);
  // A full reload owed because onReload (expired cursor / dropped buffer)
  // arrived while an earlier-page fetch was in flight.
  const pendingReloadRef = useRef(false);
  // True while a full reload owns the in-flight slot. Live messages that
  // arrive meanwhile are buffered and merged into the reloaded window: the
  // retained SSE cursor has already advanced past them, so the snapshot is
  // the only other chance to keep them.
  const reloadInFlightRef = useRef(false);
  // Live messages buffered while a full reload is owed or in flight.
  const liveBufferRef = useRef<IrisMessage[]>([]);
  // The reload implementation is referenced from fetch finalizers, which are
  // declared before it.
  const loadRef = useRef<() => Promise<void>>(async () => undefined);
  // Separate in-flight guard for sends; a double tap must issue one request.
  const sendInflightRef = useRef(false);

  const drainPendingReload = useCallback(() => {
    if (!pendingReloadRef.current || inflightRef.current) return;
    pendingReloadRef.current = false;
    void loadRef.current();
  }, []);

  const load = useCallback(async () => {
    if (!threadId) return;
    if (inflightRef.current) {
      // A full load already in flight returns the same first page, so a
      // duplicate request is dropped. A pagination fetch does not, so queue
      // the reload for its finalizer.
      if (inflightKindRef.current === "loadEarlier") {
        pendingReloadRef.current = true;
      }
      return;
    }
    inflightRef.current = true;
    inflightKindRef.current = "load";
    reloadInFlightRef.current = true;
    const gen = ++genRef.current;
    setState({ status: "loading" });
    try {
      const page: MessagePage = await fetchMessagePage(
        threadId,
        undefined,
        provider
      );
      if (genRef.current !== gen) return; // stale — reset or another load happened
      // Live messages that arrived while this reload was owed or in flight are
      // merged into the reloaded window: the snapshot can predate them and the
      // retained SSE cursor will not replay them.
      let messages = page.messages;
      const buffered = liveBufferRef.current;
      liveBufferRef.current = [];
      for (const message of buffered) {
        messages = applyLiveMessage(messages, message, threadId);
      }
      setState({
        status: "loaded",
        messages,
        nextBefore: page.nextBefore,
        loadEarlierError: null,
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      liveBufferRef.current = [];
      setState({ status: "error", message: describeMessageError(err) });
    } finally {
      if (genRef.current === gen) {
        inflightRef.current = false;
        inflightKindRef.current = null;
        reloadInFlightRef.current = false;
        drainPendingReload();
      }
    }
  }, [threadId, provider, drainPendingReload]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const loadEarlier = useCallback(async () => {
    if (inflightRef.current) return; // prevent race
    if (state.status !== "loaded") return;
    if (!state.nextBefore) return;
    const before = state.nextBefore;
    inflightRef.current = true;
    inflightKindRef.current = "loadEarlier";
    const gen = genRef.current;
    // Optimistically keep the loaded state; clear the inline earlier-page
    // error. Functional so a live message that landed since the last render
    // is not rolled back.
    setState((prev) =>
      prev.status === "loaded" ? { ...prev, loadEarlierError: null } : prev
    );
    try {
      const page: MessagePage = await fetchMessagePage(
        threadId,
        before,
        provider
      );
      if (genRef.current !== gen) return;
      // Merge into the committed window rather than the click-time snapshot: a
      // live message applied while this page was in flight has already updated
      // prev.messages, and replacing it with a stale snapshot would erase it.
      setState((prev) => {
        if (prev.status !== "loaded") return prev;
        const seen = new Set(prev.messages.map((m) => m.id));
        const older = page.messages.filter((m) => !seen.has(m.id));
        return {
          ...prev,
          messages: sortMessages([...older, ...prev.messages]),
          nextBefore: page.nextBefore,
          loadEarlierError: null,
        };
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      // Preserve the committed window (including any live message) and
      // surface an inline error; the same cursor remains for retry.
      const message = describeEarlierError(err);
      setState((prev) =>
        prev.status === "loaded"
          ? { ...prev, loadEarlierError: message }
          : prev
      );
    } finally {
      if (genRef.current === gen) {
        inflightRef.current = false;
        inflightKindRef.current = null;
        drainPendingReload();
      }
    }
  }, [state, threadId, provider, drainPendingReload]);

  const reset = useCallback(() => {
    genRef.current++; // invalidate any in-flight response
    inflightRef.current = false;
    inflightKindRef.current = null;
    pendingReloadRef.current = false;
    reloadInFlightRef.current = false;
    liveBufferRef.current = [];
    sendInflightRef.current = false;
    setSendStatus("idle");
    setSendError(null);
    setState({ status: "idle" });
  }, []);

  /**
   * Apply one live event message to the open window (IRISC-10).
   * Messages for another thread or duplicates are ignored; arrivals before
   * the first load are merged into that load's snapshot. While a full reload
   * is owed or in flight the message is also buffered, because the reload's
   * snapshot can predate it and the retained SSE cursor will not replay it.
   *
   * When the open thread names its owning instance (IRISC-40), a live event
   * attributed to a different instance is ignored: the same thread id can be
   * held by two mailboxes (IRIS-105). An event with no attribution cannot be
   * trusted into the window, so it reloads the thread through the filtered
   * read instead of being dropped (a follow-up reload is queued when one is
   * already in flight, so the snapshot cannot swallow it).
   */
  const applyMessage = useCallback(
    (message: IrisMessage) => {
      if (message.threadId !== threadId) return;
      if (provider) {
        if (message.providerInstance === "") {
          pendingReloadRef.current = true;
          drainPendingReload();
          return;
        }
        if (message.providerInstance !== provider) return;
      }
      if (reloadInFlightRef.current || pendingReloadRef.current) {
        const buffered = liveBufferRef.current;
        if (!buffered.some((entry) => entry.id === message.id)) {
          buffered.push(message);
          if (buffered.length > 500) buffered.shift();
        }
      }
      setState((prev) => {
        if (prev.status !== "loaded") return prev;
        const messages = applyLiveMessage(prev.messages, message, threadId);
        if (messages === prev.messages) return prev;
        return { ...prev, messages };
      });
    },
    [threadId, provider, drainPendingReload]
  );

  /**
   * Send one text message to the open thread.
   *
   * Returns true only when the provider accepted it and the refined message is
   * in the visible window; false leaves the caller's draft intact for retry.
   * A send failure never replaces the loaded window with a full-page error.
   */
  const send = useCallback(
    async (body: string): Promise<boolean> => {
      if (!threadId) return false;
      if (sendInflightRef.current) return false;
      sendInflightRef.current = true;
      const gen = genRef.current;
      setSendStatus("sending");
      setSendError(null);
      try {
        const sent = await sendThreadMessage(threadId, body, provider);
        if (genRef.current !== gen) return false;
        setState((prev) => {
          if (prev.status !== "loaded") return prev;
          const seen = new Set(prev.messages.map((m) => m.id));
          if (seen.has(sent.id)) return prev;
          return {
            ...prev,
            messages: sortMessages([...prev.messages, sent]),
          };
        });
        return true;
      } catch (err) {
        if (genRef.current !== gen) return false;
        setSendError(describeSendError(err));
        return false;
      } finally {
        sendInflightRef.current = false;
        setSendStatus("idle");
      }
    },
    [threadId, provider]
  );

  return {
    state,
    load,
    loadEarlier,
    send,
    sendStatus,
    sendError,
    applyMessage,
    reset,
  };
}
