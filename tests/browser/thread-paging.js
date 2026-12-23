'use strict';

// Synthetic /threads data and the cursor pager shared by the gateway-shaped
// Playwright fixture and the unit tests.
//
// `/threads` pages exactly the way Iris documents `list_threads`
// (`api/operations.yaml:37-41` at iris main `7044c46`): the cursor is either a
// bare RFC3339 timestamp or `<RFC3339>|<source>|<thread_uuid>`, results are
// ordered by `last_message_at` descending with a stable tie-break, `limit` is
// honoured, the final page is short, and malformed, wrong-arity, unknown-source
// or unknown-id cursors are rejected with 400 — matching
// `crates/iris-server/src/routes.rs` (`list_threads`, `threads_after_cursor`,
// `parse_thread_cursor`).
//
// Keeping the pager in one module means the browser fixture serves exactly the
// contract the unit tests round-trip the client-emitted cursor through.

/**
 * @typedef {{
 *   id: string,
 *   source: string,
 *   provider_instance: string,
 *   title: string,
 *   last_message_at: string,
 *   unread_count: number,
 * }} FixtureThread
 */

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SIMPLE_RE = /^[0-9a-f]{32}$/i;

const CURSOR_FORMAT_ERROR =
  "thread cursor must be RFC3339 or '<RFC3339>|<source>|<uuid>'";

/**
 * @param {number} i
 * @returns {FixtureThread}
 */
const makeThread = (i) => ({
  id: `550e8400-e29b-41d4-a716-${String(i).padStart(12, '0')}`,
  source: 'gmail',
  provider_instance: 'pilot@example.invalid',
  title: `Thread ${i}`,
  last_message_at: `2026-10-${String(20 - (i % 20)).padStart(2, '0')}T10:00:0${i % 10}.000Z`,
  unread_count: i % 3 === 0 ? 2 : 0,
});

/**
 * Timestamp shared by two threads that straddle the page-1/page-2 boundary.
 * A bare-timestamp cursor equal to this value skips every thread tied at it,
 * so the documented compound cursor is the only correct way to page past it.
 */
const TIE_TIMESTAMP = '2026-10-01T10:00:00.000Z';

/**
 * Parses an RFC3339 timestamp; null when malformed (including impossible dates).
 *
 * @param {string} value
 * @returns {number | null}
 */
function parseTimestampMs(value) {
  const match = RFC3339_RE.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const mi = Number(minute);
  const s = Number(second);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    return null;
  }
  // Reject calendar roll-over (e.g. 2026-02-31 parses as March 3).
  const calendar = new Date(Date.UTC(y, mo - 1, d));
  if (
    calendar.getUTCFullYear() !== y ||
    calendar.getUTCMonth() !== mo - 1 ||
    calendar.getUTCDate() !== d
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Normalizes a thread id to canonical lowercase UUID text; null when not a UUID.
 *
 * @param {string} value
 * @returns {string | null}
 */
function normalizeUuid(value) {
  if (UUID_RE.test(value)) return value.toLowerCase();
  if (UUID_SIMPLE_RE.test(value)) {
    const hex = value.toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return null;
}

/**
 * @typedef {{ kind: 'bare', timestampMs: number }
 *   | { kind: 'compound', timestampMs: number, source: string, id: string }
 *   | { kind: 'invalid', error: string }} ParsedThreadCursor
 */

/**
 * Parses a cursor exactly as `threads_after_cursor` does.
 *
 * @param {string} raw
 * @returns {ParsedThreadCursor}
 */
function parseThreadCursor(raw) {
  const parts = raw.split('|');
  if (parts.length === 1) {
    const timestampMs = parseTimestampMs(raw);
    if (timestampMs === null) {
      return { kind: 'invalid', error: CURSOR_FORMAT_ERROR };
    }
    return { kind: 'bare', timestampMs };
  }
  if (parts.length !== 3) {
    return { kind: 'invalid', error: CURSOR_FORMAT_ERROR };
  }
  const timestampMs = parseTimestampMs(parts[0]);
  if (timestampMs === null) {
    return { kind: 'invalid', error: CURSOR_FORMAT_ERROR };
  }
  const id = normalizeUuid(parts[2]);
  if (id === null) {
    return { kind: 'invalid', error: CURSOR_FORMAT_ERROR };
  }
  return { kind: 'compound', timestampMs, source: parts[1], id };
}

/**
 * Iris ordering: last_message_at descending, then source, then id ascending.
 *
 * @param {FixtureThread[]} threads
 * @returns {FixtureThread[]}
 */
function sortThreads(threads) {
  return [...threads].sort((a, b) => {
    const at = parseTimestampMs(a.last_message_at) ?? 0;
    const bt = parseTimestampMs(b.last_message_at) ?? 0;
    if (at !== bt) return bt - at;
    if (a.source !== b.source) return a.source < b.source ? -1 : 1;
    const aid = normalizeUuid(a.id) ?? a.id;
    const bid = normalizeUuid(b.id) ?? b.id;
    return aid < bid ? -1 : aid > bid ? 1 : 0;
  });
}

// Full synthetic thread set served by the fixture's pager.
// 19 uniquely-stamped threads (Oct 20 .. Oct 02 desc), then two threads tied at
// TIE_TIMESTAMP (ids ...019 and ...020) across the 20-row page boundary, then
// one older thread so the final page is short (2 rows).
const THREADS_ALL = sortThreads([
  ...Array.from({ length: 19 }, (_, i) => makeThread(i)),
  { ...makeThread(19), last_message_at: TIE_TIMESTAMP },
  { ...makeThread(20), last_message_at: TIE_TIMESTAMP },
  { ...makeThread(21), last_message_at: '2026-09-30T10:00:00.000Z' },
]);

const THREADS_PAGE1 = THREADS_ALL.slice(0, 20);
const THREADS_PAGE2 = THREADS_ALL.slice(20);

/**
 * Parses a `limit` query value; null when absent, 'invalid' when malformed.
 *
 * @param {string | null} raw
 * @returns {number | null | 'invalid'}
 */
function parseLimit(raw) {
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) return 'invalid';
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : 'invalid';
}

/**
 * @typedef {{ status: 200, threads: FixtureThread[] }
 *   | { status: 400, error: string }} PagedThreads
 */

/**
 * @param {FixtureThread[]} threads
 * @param {string | null | undefined} cursor
 * @param {number | null | undefined} limit
 * @returns {PagedThreads}
 */
function pageThreads(threads, cursor, limit) {
  let page = sortThreads(threads);
  if (cursor) {
    const parsed = parseThreadCursor(cursor);
    if (parsed.kind === 'invalid') {
      return { status: 400, error: parsed.error };
    }
    if (parsed.kind === 'compound') {
      const index = page.findIndex(
        (thread) =>
          parseTimestampMs(thread.last_message_at) === parsed.timestampMs &&
          thread.source === parsed.source &&
          (normalizeUuid(thread.id) ?? thread.id) === parsed.id
      );
      if (index === -1) {
        return { status: 400, error: `thread cursor not found: ${cursor}` };
      }
      page = page.slice(index + 1);
    } else {
      page = page.filter(
        (thread) => (parseTimestampMs(thread.last_message_at) ?? 0) < parsed.timestampMs
      );
    }
  }
  if (limit !== undefined && limit !== null) {
    page = page.slice(0, limit);
  }
  return { status: 200, threads: page };
}

module.exports = {
  makeThread,
  TIE_TIMESTAMP,
  CURSOR_FORMAT_ERROR,
  parseTimestampMs,
  normalizeUuid,
  parseThreadCursor,
  sortThreads,
  THREADS_ALL,
  THREADS_PAGE1,
  THREADS_PAGE2,
  parseLimit,
  pageThreads,
};
