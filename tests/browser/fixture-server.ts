/**
 * Isolated loopback fixture HTTP server for browser integration tests.
 * Provides a real HTTP endpoint that the Iris SDK hits via actual network
 * requests. No production endpoints. Token validated in Authorization header.
 *
 * `/threads` pages exactly the way Iris documents `list_threads`
 * (`api/operations.yaml:37-41` at iris main `7044c46`): the cursor is either a
 * bare RFC3339 timestamp or `<RFC3339>|<source>|<thread_uuid>`, results are
 * ordered by `last_message_at` descending with a stable tie-break, `limit` is
 * honoured, the final page is short, and malformed, wrong-arity, unknown-source
 * or unknown-id cursors are rejected with 400 — matching
 * `crates/iris-server/src/routes.rs` (`list_threads`, `threads_after_cursor`,
 * `parse_thread_cursor`).
 *
 * Supports CORS preflight so browser-exported Expo web app can call it.
 */
import http from "http";
import type { IncomingMessage, ServerResponse } from "http";

export const FIXTURE_PORT = 9999;
export const FIXTURE_TOKEN = "tok_fixture_test_abc123";
export const FIXTURE_ENDPOINT = `http://localhost:${FIXTURE_PORT}`;

export interface FixtureThread {
  id: string;
  source: string;
  provider_instance: string;
  title: string;
  last_message_at: string;
  unread_count: number;
}

// Valid synthetic thread fixtures — UUIDs, descending RFC-3339 timestamps
export const makeThread = (i: number): FixtureThread => ({
  id: `550e8400-e29b-41d4-a716-${String(i).padStart(12, "0")}`,
  source: "gmail",
  provider_instance: "pilot@example.invalid",
  title: `Thread ${i}`,
  last_message_at: `2026-10-${String(20 - (i % 20)).padStart(2, "0")}T10:00:0${i % 10}.000Z`,
  unread_count: i % 3 === 0 ? 2 : 0,
});

/**
 * Timestamp shared by two threads that straddle the page-1/page-2 boundary.
 * A bare-timestamp cursor equal to this value skips every thread tied at it,
 * so the documented compound cursor is the only correct way to page past it.
 */
export const TIE_TIMESTAMP = "2026-10-01T10:00:00.000Z";

// ---------------------------------------------------------------------------
// Cursor parsing and paging — mirrors the Iris HTTP contract
// ---------------------------------------------------------------------------

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SIMPLE_RE = /^[0-9a-f]{32}$/i;

export const CURSOR_FORMAT_ERROR =
  "thread cursor must be RFC3339 or '<RFC3339>|<source>|<uuid>'";

/** Parses an RFC3339 timestamp; null when malformed (including impossible dates). */
export function parseTimestampMs(value: string): number | null {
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

/** Normalizes a thread id to canonical lowercase UUID text; null when not a UUID. */
export function normalizeUuid(value: string): string | null {
  if (UUID_RE.test(value)) return value.toLowerCase();
  if (UUID_SIMPLE_RE.test(value)) {
    const hex = value.toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return null;
}

export type ParsedThreadCursor =
  | { kind: "bare"; timestampMs: number }
  | { kind: "compound"; timestampMs: number; source: string; id: string }
  | { kind: "invalid"; error: string };

/** Parses a cursor exactly as `threads_after_cursor` does. */
export function parseThreadCursor(raw: string): ParsedThreadCursor {
  const parts = raw.split("|");
  if (parts.length === 1) {
    const timestampMs = parseTimestampMs(raw);
    if (timestampMs === null) {
      return { kind: "invalid", error: CURSOR_FORMAT_ERROR };
    }
    return { kind: "bare", timestampMs };
  }
  if (parts.length !== 3) {
    return { kind: "invalid", error: CURSOR_FORMAT_ERROR };
  }
  const timestampMs = parseTimestampMs(parts[0]);
  if (timestampMs === null) {
    return { kind: "invalid", error: CURSOR_FORMAT_ERROR };
  }
  const id = normalizeUuid(parts[2]);
  if (id === null) {
    return { kind: "invalid", error: CURSOR_FORMAT_ERROR };
  }
  return { kind: "compound", timestampMs, source: parts[1], id };
}

/** Iris ordering: last_message_at descending, then source, then id ascending. */
export function sortThreads(threads: FixtureThread[]): FixtureThread[] {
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
export const THREADS_ALL: FixtureThread[] = sortThreads([
  ...Array.from({ length: 19 }, (_, i) => makeThread(i)),
  { ...makeThread(19), last_message_at: TIE_TIMESTAMP },
  { ...makeThread(20), last_message_at: TIE_TIMESTAMP },
  { ...makeThread(21), last_message_at: "2026-09-30T10:00:00.000Z" },
]);

export const THREADS_PAGE1 = THREADS_ALL.slice(0, 20);
export const THREADS_PAGE2 = THREADS_ALL.slice(20);

export type PagedThreads =
  | { status: 200; threads: FixtureThread[] }
  | { status: 400; error: string };

export function pageThreads(
  threads: FixtureThread[],
  cursor?: string | null,
  limit?: number | null
): PagedThreads {
  let page = sortThreads(threads);
  if (cursor) {
    const parsed = parseThreadCursor(cursor);
    if (parsed.kind === "invalid") {
      return { status: 400, error: parsed.error };
    }
    if (parsed.kind === "compound") {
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

// ---------------------------------------------------------------------------
// Scenario overrides (transport failures and canned bodies)
// ---------------------------------------------------------------------------

type ScenarioMap = Record<string, () => { status: number; body: unknown }>;

let _scenarios: ScenarioMap = {};
let _threadsCursorFailure: number | null = null;

export function setScenario(path: string, handler: () => { status: number; body: unknown }) {
  _scenarios[path] = handler;
}

/**
 * Makes the first page succeed while any request carrying a `cursor` fails with
 * the given status — used to exercise load-more failure handling against the
 * real pager instead of swapping canned bodies by call count.
 */
export function setThreadsCursorFailure(status: number | null) {
  _threadsCursorFailure = status;
}

export function resetScenarios() {
  _scenarios = {};
  _threadsCursorFailure = null;
}

function cors(res: ServerResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

function parseLimit(raw: string | null): number | null | "invalid" {
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) return "invalid";
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : "invalid";
}

export function startFixtureServer(): Promise<http.Server> {
  resetScenarios();
  return new Promise((resolve, reject) => {
    const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
      cors(res);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      // Token check
      const auth = req.headers["authorization"] ?? "";
      if (auth !== `Bearer ${FIXTURE_TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      // Route
      const url = new URL(req.url ?? "/", FIXTURE_ENDPOINT);
      const key = url.pathname;

      // Explicit scenario override wins (401/500/empty-body simulations).
      const scenario = _scenarios[key];
      if (scenario) {
        const { status, body } = scenario();
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
        return;
      }

      if (key === "/threads") {
        const cursor = url.searchParams.get("cursor");
        const limit = parseLimit(url.searchParams.get("limit"));
        if (limit === "invalid") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "limit must be an unsigned integer" }));
          return;
        }
        if (_threadsCursorFailure !== null && cursor) {
          res.writeHead(_threadsCursorFailure, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "fixture cursor failure" }));
          return;
        }
        const result = pageThreads(THREADS_ALL, cursor, limit);
        if (result.status === 400) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: result.error }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result.threads));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });

    server.on("error", reject);
    server.listen(FIXTURE_PORT, "127.0.0.1", () => resolve(server));
  });
}
