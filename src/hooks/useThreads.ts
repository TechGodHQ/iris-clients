/**
 * useThreads hook with in-flight guard to prevent pagination races.
 * - Single in-flight request at a time (via generation counter)
 * - Preserves existing rows on page-load-more error with inline error
 * - Mount/new-gateway invalidate stale responses
 * - FlatList onEndReached disabled in favour of explicit Load More button
 *   for browser-first pilot (avoids infinite auto-fetch against fixtures)
 *
 * The client has no login step: errors are gateway outcomes.
 * 403 means the gateway refused this device (tailnet identity mismatch);
 * 401 means Iris rejected the gateway's server-side credential.
 */
import { useState, useCallback, useRef, useEffect } from "react";
import { fetchThreadPage, ApiError, type ThreadPage } from "../lib/iris-api";
import { applyMessageToThreadList } from "../lib/live-updates";
import type { IrisThread } from "../types/thread";
import type { IrisMessage } from "../types/message";

export type ThreadsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; threads: IrisThread[]; nextCursor: string | null; loadMoreError: string | null }
  | { status: "error"; message: string };

export const DEVICE_NOT_ALLOWED_MESSAGE =
  "This device isn't allowed to use this gateway. It may be signed in to the wrong tailnet account.";
export const GATEWAY_REJECTED_MESSAGE = "Iris rejected the gateway.";
export const GENERIC_LOAD_ERROR = "Failed to load threads";
export const GENERIC_LOAD_MORE_ERROR = "Failed to load more threads";

export function describeLoadError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_LOAD_ERROR;
}

export function describeLoadMoreError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_LOAD_MORE_ERROR;
}

export function useThreads() {
  const [state, setState] = useState<ThreadsState>({ status: "idle" });
  // Generation counter: incremented on reset so stale callbacks ignore results
  const genRef = useRef(0);
  // In-flight guard: true while any fetch is running
  const inflightRef = useRef(false);
  // Latest committed state for event handlers without re-creating them per
  // render. Refs only update in an effect, never during render.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  // Bounded memory of applied event ids so a replayed event cannot inflate an
  // unread badge twice.
  const seenEventIdsRef = useRef<string[]>([]);

  const rememberEvent = useCallback((id: string): boolean => {
    const seen = seenEventIdsRef.current;
    if (seen.includes(id)) return false;
    seen.push(id);
    if (seen.length > 500) seen.shift();
    return true;
  }, []);

  const load = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    const gen = ++genRef.current;
    setState({ status: "loading" });
    try {
      const page: ThreadPage = await fetchThreadPage();
      if (genRef.current !== gen) return; // stale — reset happened
      setState({
        status: "loaded",
        threads: page.threads,
        nextCursor: page.nextCursor,
        loadMoreError: null,
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      setState({ status: "error", message: describeLoadError(err) });
    } finally {
      inflightRef.current = false;
    }
  }, []);

  const loadMore = useCallback(async (cursor: string) => {
    if (inflightRef.current) return; // prevent race
    if (state.status !== "loaded") return;
    inflightRef.current = true;
    const gen = genRef.current;
    // Optimistically keep the loaded state; clear loadMoreError. Functional so
    // an event that landed since the last render is not rolled back.
    setState((prev) =>
      prev.status === "loaded" ? { ...prev, loadMoreError: null } : prev
    );
    try {
      const page: ThreadPage = await fetchThreadPage(cursor);
      if (genRef.current !== gen) return;
      // Merge into the committed list rather than the click-time snapshot: a
      // live event applied while this page was in flight has already updated
      // prev.threads, and replacing it with a stale snapshot would undo it.
      setState((prev) => {
        if (prev.status !== "loaded") return prev;
        // Deduplicate by provider_instance+id; keep live-updated rows and
        // their order, appending only rows the committed page does not have.
        const seen = new Set(
          prev.threads.map((t) => `${t.provider_instance}:${t.id}`)
        );
        const fresh = page.threads.filter(
          (t) => !seen.has(`${t.provider_instance}:${t.id}`)
        );
        return {
          ...prev,
          threads: [...prev.threads, ...fresh],
          nextCursor: page.nextCursor,
          loadMoreError: null,
        };
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      // Preserve the committed rows (including any live update), surface the
      // inline error and keep the cursor for retry.
      const message = describeLoadMoreError(err);
      setState((prev) =>
        prev.status === "loaded"
          ? { ...prev, loadMoreError: message }
          : prev
      );
    } finally {
      inflightRef.current = false;
    }
  }, [state.status]);

  const reset = useCallback(() => {
    genRef.current++; // invalidate any in-flight
    inflightRef.current = false;
    setState({ status: "idle" });
  }, []);

  /**
   * Reload the first page without leaving the loaded view (IRISC-10).
   *
   * Used by the manual Refresh control, by an event naming a thread that is
   * not in the loaded page (a new thread) and by the expired-cursor fallback.
   * A failure keeps the visible rows; the manual control remains available.
   * Before the first successful load this falls back to the normal load.
   */
  const refresh = useCallback(async () => {
    if (stateRef.current.status !== "loaded") {
      await load();
      return;
    }
    if (inflightRef.current) return;
    inflightRef.current = true;
    const gen = ++genRef.current;
    try {
      const page: ThreadPage = await fetchThreadPage();
      if (genRef.current !== gen) return;
      setState({
        status: "loaded",
        threads: page.threads,
        nextCursor: page.nextCursor,
        loadMoreError: null,
      });
    } catch {
      // Keep the visible list and its cursor on a silent refresh failure.
    } finally {
      if (genRef.current === gen) inflightRef.current = false;
    }
  }, [load]);

  /**
   * Apply one live message event to the loaded list (IRISC-10). Events that
   * arrive before the first page has loaded are ignored; the load snapshots
   * the current threads. An unknown thread triggers a silent page-1 refresh
   * so newly created threads appear without a user-initiated reload.
   */
  const applyMessage = useCallback(
    (message: IrisMessage) => {
      if (!rememberEvent(message.id)) return;
      const current = stateRef.current;
      if (current.status !== "loaded") return;
      // The unknown-thread check uses the last committed page; a stale answer
      // only costs one in-flight-guarded page-1 refresh. The list update
      // itself is functional, so every event dispatched from one SSE chunk
      // (reconnect replay or a burst) composes with the previous one instead
      // of overwriting it from a pre-batch snapshot.
      if (!current.threads.some((thread) => thread.id === message.threadId)) {
        void refresh();
        return;
      }
      setState((prev) => {
        if (prev.status !== "loaded") return prev;
        const threads = applyMessageToThreadList(prev.threads, message);
        if (threads === null) return prev;
        return { ...prev, threads };
      });
    },
    [refresh, rememberEvent]
  );

  return { state, load, loadMore, refresh, applyMessage, reset };
}
