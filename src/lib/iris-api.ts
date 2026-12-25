/**
 * Iris client factory. Wraps @techgod/iris-client IrisClient.
 *
 * The client is built with the gateway API base only — no token is passed and
 * no Authorization header is added by this app. The tailnet gateway holds the
 * Iris bearer token server-side, and tailnet membership is the login.
 */
import { IrisClient, ApiError } from "@techgod/iris-client";
import { apiBaseUrl } from "./gateway";
import { refineThread, type IrisThread } from "../types/thread";
import { refineMessage, type IrisMessage } from "../types/message";
import { refineContact, type IrisContact } from "../types/contact";

export { ApiError };

export const PAGE_SIZE = 20;
export const MESSAGE_PAGE_SIZE = 20;
export const CONTACT_PAGE_SIZE = 20;

export interface ThreadPage {
  threads: IrisThread[];
  nextCursor: string | null;
}

export interface MessagePage {
  /** Oldest-first within the returned window, exactly how Iris orders messages. */
  messages: IrisMessage[];
  /** Exclusive `before` cursor for the previous window, or null when the start is reached. */
  nextBefore: string | null;
}

export interface ContactPage {
  /** Contacts in Iris order: display_name, then source, source_id and id. */
  contacts: IrisContact[];
  /** Contact-ID cursor for the next window, or null when the list is complete. */
  nextCursor: string | null;
}

function makeClient(): IrisClient {
  return new IrisClient({ baseUrl: apiBaseUrl() });
}

export async function fetchThreadPage(cursor?: string): Promise<ThreadPage> {
  const client = makeClient();
  const params = cursor
    ? { limit: PAGE_SIZE, cursor }
    : { limit: PAGE_SIZE };
  const raw = await client.listThreads(params);

  // A malformed record must not turn an incomplete response into a successful page.
  // The generic error prevents remote content from entering UI diagnostics.
  if (!Array.isArray(raw)) throw new Error("Invalid thread response");
  let threads: IrisThread[];
  try {
    threads = raw.map(refineThread);
  } catch {
    throw new Error("Invalid thread response");
  }

  // Cursor: last_message_at|source|id — tie-safe per API contract.
  // Only emit cursor when we received a full page of VALID refined threads.
  const last = threads[threads.length - 1];
  const nextCursor =
    raw.length === PAGE_SIZE && last
      ? `${last.last_message_at}|${last.source}|${last.id}`
      : null;

  return { threads, nextCursor };
}

/**
 * Fetch one window of messages for a thread through the generated SDK.
 *
 * Iris orders messages oldest-first within a window and exposes an exclusive
 * `before` timestamp cursor (there is no message cursor), so a full page means
 * there may be earlier messages and the window's oldest timestamp is the next
 * `before` value.
 */
export async function fetchMessagePage(
  threadId: string,
  before?: string
): Promise<MessagePage> {
  const client = makeClient();
  const params = before
    ? { thread_id: threadId, limit: MESSAGE_PAGE_SIZE, before }
    : { thread_id: threadId, limit: MESSAGE_PAGE_SIZE };
  const raw = await client.listMessages(params);

  // A malformed record must not turn an incomplete response into a successful page.
  // The generic error prevents remote content from entering UI diagnostics.
  if (!Array.isArray(raw)) throw new Error("Invalid message response");
  let messages: IrisMessage[];
  try {
    messages = raw.map(refineMessage);
  } catch {
    throw new Error("Invalid message response");
  }

  // Defensive ordering: the route sorts ascending by timestamp then id; keep
  // the same deterministic order here so the UI is oldest-to-newest regardless
  // of provider quirks.
  messages.sort(
    (a, b) =>
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  const oldest = messages[0];
  const nextBefore =
    raw.length === MESSAGE_PAGE_SIZE && oldest ? oldest.timestamp : null;

  return { messages, nextBefore };
}

/**
 * Send one text message to a thread through the generated SDK (IRISC-9).
 *
 * Only the documented `thread_id` and `body` parameters are sent; attachments
 * stay out of scope. The returned opaque Message is validated with the same
 * guard as the list path so malformed provider output never reaches the UI.
 */
export async function sendThreadMessage(
  threadId: string,
  body: string
): Promise<IrisMessage> {
  const client = makeClient();
  const raw = await client.sendMessage({ thread_id: threadId, body });
  try {
    return refineMessage(raw);
  } catch {
    throw new Error("Invalid sent message response");
  }
}

/**
 * Fetch one window of contacts through the generated SDK (IRISC-15).
 *
 * Iris orders contacts by display_name (nulls first), then source, source_id
 * and id, and pages them with a contact-ID cursor ("returns contacts after
 * this ID in deterministic sort order"). A full page means there may be more,
 * so the window's last id is the next cursor.
 */
export async function fetchContactPage(cursor?: string): Promise<ContactPage> {
  const client = makeClient();
  const params = cursor
    ? { limit: CONTACT_PAGE_SIZE, cursor }
    : { limit: CONTACT_PAGE_SIZE };
  const raw = await client.listContacts(params);

  // A malformed record must not turn an incomplete response into a successful page.
  // The generic error prevents remote content from entering UI diagnostics.
  if (!Array.isArray(raw)) throw new Error("Invalid contact response");
  let contacts: IrisContact[];
  try {
    contacts = raw.map(refineContact);
  } catch {
    throw new Error("Invalid contact response");
  }

  const last = contacts[contacts.length - 1];
  const nextCursor =
    raw.length === CONTACT_PAGE_SIZE && last ? last.id : null;

  return { contacts, nextCursor };
}
