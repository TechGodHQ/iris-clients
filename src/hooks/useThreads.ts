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
import { applyMessageToThreadList, matchesThread } from "../lib/live-updates";
import {
  classifyMessageSource,
  getSelectedSource,
  normalizeSource,
  setSelectedSource,
} from "../lib/source-filter";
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

/**
 * Apply one buffered live event to a freshly fetched page-1 snapshot (IRISC-10).
 *
 * The snapshot can predate an event that already arrived on the stream. Apply
 * the event only when the fetched row is older than the event timestamp; when
 * the row is at or beyond it the snapshot already accounts for that message
 * (or a later one), so re-applying would double count the unread badge.
 */
function applyLiveEventToSnapshot(
  threads: IrisThread[],
  message: IrisMessage
): IrisThread[] {
  const row = threads.find((thread) => matchesThread(thread, message));
  if (!row) return threads;
  if (
    new Date(message.timestamp).getTime() <=
    new Date(row.last_message_at).getTime()
  ) {
    return threads;
  }
  return applyMessageToThreadList(threads, message) ?? threads;
}

export function useThreads() {
  const [state, setState] = useState<ThreadsState>({ status: "idle" });
  // Active source filter (IRISC-40); null = "All". Seeded from module memory so
  // returning from a thread restores the filtered list.
  const [source, setSource] = useState<string | null>(() => getSelectedSource());
  // Every fetch reads the filter from this ref so a selection change cannot
  // race a request that was prepared from a stale render.
  const filterRef = useRef<string | null>(source);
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
  // Event ids that named a thread outside the committed page. They move to
  // the seen list only once a page-1 refresh that covers them succeeds, so a
  // refresh suppressed behind an in-flight fetch cannot strand them as
  // seen-but-unapplied.
  const pendingEventIdsRef = useRef<string[]>([]);
  // A page-1 refresh owed because an unknown-thread event, the expired-cursor
  // reload or a manual Refresh arrived while another fetch was in flight.
  const pendingRefreshRef = useRef(false);
  // True while a page-1 refresh owns the in-flight slot. Known-thread events
  // that arrive meanwhile are buffered and applied to the fetched snapshot
  // before it replaces the visible list.
  const refreshInFlightRef = useRef(false);
  // Known-thread events buffered while a page-1 refresh is owed or in flight.
  const refreshBufferRef = useRef<IrisMessage[]>([]);
  // Refresh implementation referenced from fetch finalizers, which are
  // declared before it.
  const performRefreshRef = useRef<() => Promise<void>>(async () => undefined);

  const rememberEvent = useCallback((id: string): boolean => {
    const seen = seenEventIdsRef.current;
    if (seen.includes(id)) return false;
    seen.push(id);
    if (seen.length > 500) seen.shift();
    return true;
  }, []);

  /** Park an event for a thread outside the committed page until a refresh. */
  const queueUnknownEvent = useCallback((id: string) => {
    if (seenEventIdsRef.current.includes(id)) return;
    const pending = pendingEventIdsRef.current;
    if (pending.includes(id)) return;
    pending.push(id);
    if (pending.length > 500) pending.shift();
  }, []);

  const drainPendingRefresh = useCallback(() => {
    if (!pendingRefreshRef.current || inflightRef.current) return;
    pendingRefreshRef.current = false;
    void performRefreshRef.current();
  }, []);

  /**
   * Reload the first page without leaving the loaded view (IRISC-10).
   *
   * Used by the manual Refresh control, by an event naming a thread that is
   * not in the loaded page (a new thread) and by the expired-cursor fallback.
   * A failure keeps the visible rows; the manual control remains available.
   * When another fetch is in flight the request is queued and drained by that
   * fetch's finalizer, so a reload is never silently dropped.
   */
  const performRefresh = useCallback(async () => {
    if (inflightRef.current) {
      pendingRefreshRef.current = true;
      return;
    }
    inflightRef.current = true;
    refreshInFlightRef.current = true;
    const gen = ++genRef.current;
    // Events queued before this fetch starts are covered by its snapshot if it
    // lands. Events arriving while it is in flight are left queued: their own
    // arrival scheduled the follow-up refresh that covers them.
    const covering = pendingEventIdsRef.current;
    pendingEventIdsRef.current = [];
    try {
      const page: ThreadPage = await fetchThreadPage(
        undefined,
        filterRef.current ?? undefined
      );
      if (genRef.current !== gen) return;
      for (const id of covering) rememberEvent(id);
      // Known-thread events buffered while this refresh was owed or in flight
      // are applied to the fetched snapshot before it replaces the list: the
      // snapshot can predate an event that already arrived on the stream, and
      // an overwritten update is not repaired by a replay (its id is
      // remembered only once the event has actually been applied).
      let threads = page.threads;
      const buffered = refreshBufferRef.current;
      refreshBufferRef.current = [];
      for (const event of buffered) {
        rememberEvent(event.id);
        threads = applyLiveEventToSnapshot(threads, event);
      }
      setState({
        status: "loaded",
        threads,
        nextCursor: page.nextCursor,
        loadMoreError: null,
      });
    } catch {
      // Keep the visible list and its cursor on a silent refresh failure; the
      // uncovered event ids stay queued for the next successful refresh.
      if (genRef.current === gen) {
        pendingEventIdsRef.current = [
          ...new Set([...covering, ...pendingEventIdsRef.current]),
        ].slice(-500);
        // A failed refresh must not swallow buffered live updates: apply them
        // to the visible list and remember them so a replay is a no-op.
        const buffered = refreshBufferRef.current;
        refreshBufferRef.current = [];
        if (buffered.length > 0) {
          setState((prev) => {
            if (prev.status !== "loaded") return prev;
            let threads = prev.threads;
            for (const event of buffered) {
              threads = applyMessageToThreadList(threads, event) ?? threads;
            }
            return { ...prev, threads };
          });
          for (const event of buffered) rememberEvent(event.id);
        }
      }
    } finally {
      if (genRef.current === gen) {
        inflightRef.current = false;
        refreshInFlightRef.current = false;
        drainPendingRefresh();
      }
    }
  }, [rememberEvent, drainPendingRefresh]);

  useEffect(() => {
    performRefreshRef.current = performRefresh;
  }, [performRefresh]);

  const refresh = useCallback(async () => {
    pendingRefreshRef.current = true;
    if (inflightRef.current) return;
    pendingRefreshRef.current = false;
    await performRefresh();
  }, [performRefresh]);

  const load = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    const gen = ++genRef.current;
    setState({ status: "loading" });
    try {
      const page: ThreadPage = await fetchThreadPage(
        undefined,
        filterRef.current ?? undefined
      );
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
      if (genRef.current === gen) {
        inflightRef.current = false;
        drainPendingRefresh();
      }
    }
  }, [drainPendingRefresh]);

  /**
   * Choose one configured provider instance, or null for "All" (IRISC-40).
   *
   * A real change invalidates any in-flight request and everything parked for
   * it, remembers the choice for the next mount (returning from a thread) and
   * reloads the first page under the new filter.
   */
  const selectSource = useCallback(
    (providerInstance: string | null) => {
      const next = normalizeSource(providerInstance);
      if (filterRef.current === next) return;
      filterRef.current = next;
      setSelectedSource(next);
      setSource(next);
      genRef.current++; // invalidate the in-flight request
      inflightRef.current = false;
      pendingRefreshRef.current = false;
      refreshInFlightRef.current = false;
      refreshBufferRef.current = [];
      pendingEventIdsRef.current = [];
      seenEventIdsRef.current = [];
      void load();
    },
    [load]
  );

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
      const page: ThreadPage = await fetchThreadPage(
        cursor,
        filterRef.current ?? undefined
      );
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
      if (genRef.current === gen) {
        inflightRef.current = false;
        drainPendingRefresh();
      }
    }
  }, [state.status, drainPendingRefresh]);

  const reset = useCallback(() => {
    genRef.current++; // invalidate any in-flight
    inflightRef.current = false;
    pendingRefreshRef.current = false;
    refreshInFlightRef.current = false;
    refreshBufferRef.current = [];
    pendingEventIdsRef.current = [];
    // A different gateway may not carry the selected instance at all.
    filterRef.current = null;
    setSelectedSource(null);
    setSource(null);
    setState({ status: "idle" });
  }, []);

  /**
   * Apply one live message event to the loaded list (IRISC-10).
   *
   * An event for a thread outside the committed page queues one page-1
   * refresh, drained when any in-flight fetch settles, so newly created or
   * page-2 threads are covered without a user-initiated reload. Such an event
   * id is remembered only when that refresh lands. Events that arrive before
   * the first page has loaded are treated the same way: the load in flight may
   * predate them, so a refresh is queued behind it.
   *
   * The list update itself is functional, so every event dispatched from one
   * SSE chunk (reconnect replay or a burst) composes with the previous one
   * instead of overwriting it from a pre-batch snapshot.
   */
  const applyMessage = useCallback(
    (message: IrisMessage) => {
      // A filtered list accepts its own source's events and refuses another
      // source's. An event with no owning instance cannot be attributed: it
      // refreshes the filtered page 1 instead of being dropped, so a record
      // without the optional carrier still updates the narrowed list (IRISC-40).
      const match = classifyMessageSource(message, filterRef.current);
      if (match === "other") return;
      if (match === "unknown") {
        queueUnknownEvent(message.id);
        pendingRefreshRef.current = true;
        drainPendingRefresh();
        return;
      }
      const current = stateRef.current;
      if (current.status !== "loaded") {
        queueUnknownEvent(message.id);
        pendingRefreshRef.current = true;
        drainPendingRefresh();
        return;
      }
      // The unknown-thread check uses the last committed page; a stale answer
      // only costs one queued page-1 refresh.
      if (!current.threads.some((thread) => thread.id === message.threadId)) {
        queueUnknownEvent(message.id);
        pendingRefreshRef.current = true;
        drainPendingRefresh();
        return;
      }
      // A page-1 refresh that is owed or in flight replaces the list with a
      // snapshot that may predate this event. Park known-thread events for
      // that snapshot instead of applying and remembering them where the
      // refresh would erase the update.
      if (refreshInFlightRef.current || pendingRefreshRef.current) {
        if (seenEventIdsRef.current.includes(message.id)) return;
        const buffered = refreshBufferRef.current;
        if (buffered.some((event) => event.id === message.id)) return;
        buffered.push(message);
        if (buffered.length > 500) buffered.shift();
        return;
      }
      if (!rememberEvent(message.id)) return;
      setState((prev) => {
        if (prev.status !== "loaded") return prev;
        const threads = applyMessageToThreadList(prev.threads, message);
        if (threads === null) return prev;
        return { ...prev, threads };
      });
    },
    [drainPendingRefresh, queueUnknownEvent, rememberEvent]
  );

  return {
    state,
    source,
    selectSource,
    load,
    loadMore,
    refresh,
    applyMessage,
    reset,
  };
}
