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
import { useState, useCallback, useRef } from "react";
import {
  fetchMessagePage,
  ApiError,
  type MessagePage,
} from "../lib/iris-api";
import type { IrisMessage } from "../types/message";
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

export function useMessages(threadId: string) {
  const [state, setState] = useState<MessagesState>({ status: "idle" });
  // Generation counter: incremented on each load/reset so stale callbacks ignore results.
  const genRef = useRef(0);
  // In-flight guard: true while any fetch is running.
  const inflightRef = useRef(false);

  const load = useCallback(async () => {
    if (!threadId) return;
    if (inflightRef.current) return;
    inflightRef.current = true;
    const gen = ++genRef.current;
    setState({ status: "loading" });
    try {
      const page: MessagePage = await fetchMessagePage(threadId);
      if (genRef.current !== gen) return; // stale — reset or another load happened
      setState({
        status: "loaded",
        messages: page.messages,
        nextBefore: page.nextBefore,
        loadEarlierError: null,
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      setState({ status: "error", message: describeMessageError(err) });
    } finally {
      if (genRef.current === gen) inflightRef.current = false;
    }
  }, [threadId]);

  const loadEarlier = useCallback(async () => {
    if (inflightRef.current) return; // prevent race
    if (state.status !== "loaded") return;
    if (!state.nextBefore) return;
    const before = state.nextBefore;
    const existingMessages = state.messages;
    inflightRef.current = true;
    const gen = genRef.current;
    // Optimistically keep loaded state; clear the inline earlier-page error.
    setState({
      status: "loaded",
      messages: existingMessages,
      nextBefore: before,
      loadEarlierError: null,
    });
    try {
      const page: MessagePage = await fetchMessagePage(threadId, before);
      if (genRef.current !== gen) return;
      const seen = new Set(existingMessages.map((m) => m.id));
      const older = page.messages.filter((m) => !seen.has(m.id));
      setState({
        status: "loaded",
        messages: sortMessages([...older, ...existingMessages]),
        nextBefore: page.nextBefore,
        loadEarlierError: null,
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      // Preserve the already-visible window and surface an inline error.
      setState({
        status: "loaded",
        messages: existingMessages,
        nextBefore: before,
        loadEarlierError: describeEarlierError(err),
      });
    } finally {
      if (genRef.current === gen) inflightRef.current = false;
    }
  }, [state, threadId]);

  const reset = useCallback(() => {
    genRef.current++; // invalidate any in-flight response
    inflightRef.current = false;
    setState({ status: "idle" });
  }, []);

  return { state, load, loadEarlier, reset };
}
