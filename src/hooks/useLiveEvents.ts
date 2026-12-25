/**
 * One live subscription for a screen (IRISC-10).
 *
 * The hook owns the abort controller and the retained replay cursor, so a
 * reconnect after a drop continues from the last frame id, and a returning
 * app (AppState -> active, including Android background) reconnects
 * immediately with that same cursor. Unmounting aborts the stream.
 *
 * Callbacks are kept in refs so an inline callback from the screen does not
 * tear down and reopen the subscription on every render.
 */
import React from "react";
import { AppState } from "react-native";
import {
  runEventStreamLoop,
  type EventLoopCursor,
} from "../lib/event-stream";
import type { IrisMessage } from "../types/message";

export interface UseLiveEventsOptions {
  /** When set, only that thread's events are requested. */
  threadId?: string | null;
  onMessage: (message: IrisMessage) => void;
  /** Full reload after an expired cursor or dropped live buffer. */
  onReload: () => void;
  enabled?: boolean;
}

export function useLiveEvents({
  threadId,
  onMessage,
  onReload,
  enabled = true,
}: UseLiveEventsOptions): void {
  const messageRef = React.useRef(onMessage);
  const reloadRef = React.useRef(onReload);
  // Keep the latest callbacks without re-opening the stream; refs are written
  // in effects, never during render.
  React.useEffect(() => {
    messageRef.current = onMessage;
  }, [onMessage]);
  React.useEffect(() => {
    reloadRef.current = onReload;
  }, [onReload]);

  const abortRef = React.useRef<AbortController | null>(null);
  // One cursor per mounted subscription; it survives connection restarts so
  // reconnects resume after the last delivered event.
  const cursorRef = React.useRef<EventLoopCursor>({ current: null });

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const start = () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      void runEventStreamLoop({
        threadId,
        signal: controller.signal,
        cursor: cursorRef.current,
        onMessage: (message) => {
          if (!cancelled) messageRef.current(message);
        },
        onReload: () => {
          if (!cancelled) reloadRef.current();
        },
      }).catch(() => {
        // The loop only rejects on an unexpected internal error; the visible
        // data path keeps its own error states and manual Refresh control.
      });
    };

    start();

    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active" && !cancelled) start();
    });

    return () => {
      cancelled = true;
      appState.remove();
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [threadId, enabled]);
}
