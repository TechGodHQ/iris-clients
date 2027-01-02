/**
 * Unit tests for the message guard (IRISC-14) — RED/GREEN.
 *
 * Mirrors thread.unit.test.ts: mandatory Iris message fields are validated at
 * the boundary, optional fields get safe defaults, and bad records are
 * rejected before they reach the UI.
 */
import { refineMessage, MessageRefinementError } from "../../src/types/message";

// Synthetic identifiers — no real addresses or inbox content
const MESSAGE_ID = "7c9e6679-7425-40de-944b-6cb5f8b0e1a2";
const THREAD_ID = "550e8400-e29b-41d4-a716-446655440000";
const SENDER_ID = "8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607182";

const validRaw = () => ({
  id: MESSAGE_ID,
  thread_id: THREAD_ID,
  source: "gmail",
  source_id: "synthetic-source-1",
  sender: {
    id: SENDER_ID,
    source: "gmail",
    provider_instance: "pilot@example.invalid",
    source_id: "pilot@example.invalid",
    display_name: "Pilot Example",
    avatar_url: null,
    metadata: null,
  },
  kind: "text",
  body: "Synthetic message body",
  attachments: [],
  timestamp: "2026-10-25T09:00:00Z",
  is_outbound: false,
  metadata: null,
});

describe("refineMessage", () => {
  it("refines a complete valid message record", () => {
    const m = refineMessage(validRaw() as Record<string, unknown>);
    expect(m.id).toBe(MESSAGE_ID);
    expect(m.threadId).toBe(THREAD_ID);
    expect(m.source).toBe("gmail");
    expect(m.senderName).toBe("Pilot Example");
    expect(m.senderSourceId).toBe("pilot@example.invalid");
    expect(m.body).toBe("Synthetic message body");
    expect(m.timestamp).toBe("2026-10-25T09:00:00Z");
    expect(m.isOutbound).toBe(false);
    expect(m.kind).toBe("text");
    // The embedded sender Contact is the declared carrier of the instance.
    expect(m.providerInstance).toBe("pilot@example.invalid");
  });

  it("ignores a top-level provider_instance the Message model does not declare", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete (raw.sender as Record<string, unknown>).provider_instance;
    raw.provider_instance = "top-level@example.invalid";
    const m = refineMessage(raw);
    expect(m.providerInstance).toBe("");
  });

  it("handles absent sender display_name with null", () => {
    const raw = validRaw();
    (raw.sender as Record<string, unknown>).display_name = null;
    const m = refineMessage(raw as Record<string, unknown>);
    expect(m.senderName).toBeNull();
    expect(m.senderSourceId).toBe("pilot@example.invalid");
  });

  it("handles absent optional is_outbound and kind", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.is_outbound;
    delete raw.kind;
    const m = refineMessage(raw);
    expect(m.isOutbound).toBe(false);
    expect(m.kind).toBe("text");
  });

  it("keeps an empty body (legal for non-text kinds)", () => {
    const raw = validRaw();
    raw.body = "";
    const m = refineMessage(raw as Record<string, unknown>);
    expect(m.body).toBe("");
  });

  // Mandatory field rejection tests

  it("rejects a record with missing id", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.id;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with empty string id", () => {
    const raw = validRaw();
    raw.id = "";
    expect(() => refineMessage(raw as Record<string, unknown>)).toThrow(
      MessageRefinementError
    );
  });

  it("rejects a record with numeric id (no coercion)", () => {
    const raw = validRaw() as Record<string, unknown>;
    raw.id = 12345;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with missing thread_id", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.thread_id;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with missing source", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.source;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with non-string body", () => {
    const raw = validRaw() as Record<string, unknown>;
    raw.body = null;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with missing timestamp", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.timestamp;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record with an invalid timestamp", () => {
    const raw = validRaw();
    raw.timestamp = "not-a-date";
    expect(() => refineMessage(raw as Record<string, unknown>)).toThrow(
      MessageRefinementError
    );
  });

  it("rejects a record with missing sender", () => {
    const raw = validRaw() as Record<string, unknown>;
    delete raw.sender;
    expect(() => refineMessage(raw)).toThrow(MessageRefinementError);
  });

  it("rejects a record whose sender lacks an id", () => {
    const raw = validRaw();
    (raw.sender as Record<string, unknown>).id = "";
    expect(() => refineMessage(raw as Record<string, unknown>)).toThrow(
      MessageRefinementError
    );
  });
});
