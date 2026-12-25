'use strict';

// Synthetic Messages for the gateway-shaped Playwright fixture and its unit
// round-trips.
//
// Mirrors Iris `list_messages` (`api/operations.yaml:3-22`, route in
// `crates/iris-server/src/routes.rs`): results are ordered oldest-first within
// the window, `before` is an exclusive RFC3339 timestamp cursor, `limit` is
// honoured, and the returned window is the latest `limit` messages older than
// `before` (the SMS provider's documented paging behaviour). No `before`
// returns the newest window, which is what the thread view shows first.
//
// `/threads/<index>` synthetic threads come from thread-paging.js; thread 0
// carries 25 messages so the 20-message first page has an earlier page, thread
// 1 is empty, and the rest carry a short page.

const { THREADS_ALL, parseTimestampMs, parseLimit } = require('./thread-paging');

const MESSAGE_PAGE_SIZE = 20;

const SENDER_ID = '8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182';

/**
 * @typedef {{
 *   id: string,
 *   thread_id: string,
 *   source: string,
 *   source_id: string,
 *   sender: Record<string, unknown>,
 *   kind: string,
 *   body: string,
 *   attachments: unknown[],
 *   timestamp: string,
 *   is_outbound: boolean,
 *   metadata: unknown,
 * }} FixtureMessage
 */

const uuidSuffix = (n) => n.toString(16).padStart(12, '0');

/**
 * @param {string} threadId
 * @param {number} threadIndex
 * @param {number} i
 * @returns {FixtureMessage}
 */
const makeMessage = (threadId, threadIndex, i) => ({
  id: `7c9e6679-7425-40de-944b-${uuidSuffix(threadIndex * 1000 + i)}`,
  thread_id: threadId,
  source: 'gmail',
  source_id: `synthetic-source-${threadIndex}-${i}`,
  sender: {
    id: SENDER_ID,
    source: 'gmail',
    provider_instance: 'pilot@example.invalid',
    source_id: 'pilot@example.invalid',
    display_name: 'Pilot Example',
    avatar_url: null,
    metadata: null,
  },
  kind: 'text',
  body: `Message ${i}`,
  attachments: [],
  // Strictly increasing minute offsets keep the `before` boundary unambiguous.
  timestamp: new Date(
    Date.UTC(2026, 9, 25, 9, 0, 0) + (threadIndex * 24 * 60 + i) * 60_000
  ).toISOString(),
  is_outbound: i % 2 === 0,
  metadata: null,
});

/** @type {Map<string, FixtureMessage[]>} */
const MESSAGES_BY_THREAD = new Map(
  THREADS_ALL.map((thread, index) => {
    const count = index === 0 ? 25 : index === 1 ? 0 : 3;
    return [
      thread.id,
      Array.from({ length: count }, (_, i) => makeMessage(thread.id, index, i)),
    ];
  })
);

/**
 * @param {FixtureMessage[]} messages
 * @returns {FixtureMessage[]}
 */
function sortMessages(messages) {
  return [...messages].sort((a, b) => {
    const at = parseTimestampMs(a.timestamp) ?? 0;
    const bt = parseTimestampMs(b.timestamp) ?? 0;
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * @param {FixtureMessage[]} messages
 * @param {string | null | undefined} before
 * @param {string | null | undefined} limit
 * @returns {{ status: 200, messages: FixtureMessage[] } | { status: 400, error: string }}
 */
function pageMessages(messages, before, limit) {
  let beforeMs = null;
  if (before !== null && before !== undefined && before !== '') {
    beforeMs = parseTimestampMs(before);
    if (beforeMs === null) {
      return { status: 400, error: "before must be an RFC3339 timestamp" };
    }
  }
  const parsedLimit = parseLimit(limit === undefined ? null : limit);
  if (parsedLimit === 'invalid') {
    return { status: 400, error: 'limit must be an unsigned integer' };
  }

  let window = sortMessages(messages);
  if (beforeMs !== null) {
    window = window.filter(
      (message) => (parseTimestampMs(message.timestamp) ?? 0) < beforeMs
    );
  }
  const cap = parsedLimit === null ? MESSAGE_PAGE_SIZE : parsedLimit;
  const page = window.slice(Math.max(0, window.length - cap));
  return { status: 200, messages: page };
}

module.exports = {
  MESSAGE_PAGE_SIZE,
  MESSAGES_BY_THREAD,
  makeMessage,
  sortMessages,
  pageMessages,
};
