/**
 * Contacts hook (IRISC-15).
 *
 * Mirrors the threads list: a generation counter so a stale response from a
 * previous load can never land in state, an in-flight guard so a double tap
 * issues one request, and the same gateway error semantics (403 = device not
 * allowed on this tailnet account, 401 = Iris rejected the gateway).
 *
 * Load-more appends the next contact window and keeps the existing rows with
 * an inline error when a later page fails. Rows are deduplicated by the Iris
 * contact id, which is globally unique.
 */
import { useState, useCallback, useRef } from "react";
import {
  fetchContactPage,
  ApiError,
  type ContactPage,
} from "../lib/iris-api";
import type { IrisContact } from "../types/contact";
import {
  DEVICE_NOT_ALLOWED_MESSAGE,
  GATEWAY_REJECTED_MESSAGE,
} from "./useThreads";

export type ContactsState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "loaded";
      contacts: IrisContact[];
      nextCursor: string | null;
      loadMoreError: string | null;
    }
  | { status: "error"; message: string };

export const GENERIC_CONTACTS_ERROR = "Failed to load contacts";
export const GENERIC_CONTACTS_MORE_ERROR = "Failed to load more contacts";

export function describeContactsError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_CONTACTS_ERROR;
}

export function describeContactsMoreError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return DEVICE_NOT_ALLOWED_MESSAGE;
    if (err.status === 401) return GATEWAY_REJECTED_MESSAGE;
  }
  return GENERIC_CONTACTS_MORE_ERROR;
}

export function useContacts() {
  const [state, setState] = useState<ContactsState>({ status: "idle" });
  // Generation counter: incremented on reset so stale callbacks ignore results.
  const genRef = useRef(0);
  // In-flight guard: true while any fetch is running.
  const inflightRef = useRef(false);

  const load = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    const gen = ++genRef.current;
    setState({ status: "loading" });
    try {
      const page: ContactPage = await fetchContactPage();
      if (genRef.current !== gen) return; // stale — reset happened
      setState({
        status: "loaded",
        contacts: page.contacts,
        nextCursor: page.nextCursor,
        loadMoreError: null,
      });
    } catch (err) {
      if (genRef.current !== gen) return;
      setState({ status: "error", message: describeContactsError(err) });
    } finally {
      if (genRef.current === gen) inflightRef.current = false;
    }
  }, []);

  const loadMore = useCallback(
    async (cursor: string) => {
      if (inflightRef.current) return; // prevent race
      if (state.status !== "loaded") return;
      const existingContacts = state.contacts;
      const existingCursor = state.nextCursor;
      inflightRef.current = true;
      const gen = genRef.current;
      // Optimistically keep loaded state; clear the inline load-more error.
      setState({
        status: "loaded",
        contacts: existingContacts,
        nextCursor: existingCursor,
        loadMoreError: null,
      });
      try {
        const page: ContactPage = await fetchContactPage(cursor);
        if (genRef.current !== gen) return;
        const seen = new Set(existingContacts.map((c) => c.id));
        const fresh = page.contacts.filter((c) => !seen.has(c.id));
        setState({
          status: "loaded",
          contacts: [...existingContacts, ...fresh],
          nextCursor: page.nextCursor,
          loadMoreError: null,
        });
      } catch (err) {
        if (genRef.current !== gen) return;
        // Preserve existing rows, surface an inline error.
        setState({
          status: "loaded",
          contacts: existingContacts,
          nextCursor: existingCursor,
          loadMoreError: describeContactsMoreError(err),
        });
      } finally {
        if (genRef.current === gen) inflightRef.current = false;
      }
    },
    [state]
  );

  const reset = useCallback(() => {
    genRef.current++; // invalidate any in-flight response
    inflightRef.current = false;
    setState({ status: "idle" });
  }, []);

  return { state, load, loadMore, reset };
}
