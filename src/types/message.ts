/**
 * Guarded refinement of the opaque Message record from @techgod/iris-client.
 *
 * Iris guarantees the mandatory fields below on every normalized message; a
 * record missing them (or carrying a non-date timestamp) is rejected with a
 * typed error so malformed provider data surfaces before it reaches the UI —
 * the same contract `refineThread` applies to thread records.
 */

export interface IrisMessage {
  id: string; // UUID - mandatory
  threadId: string; // UUID - mandatory
  source: string; // provider type - mandatory
  senderName: string | null; // contact display name, if known
  senderSourceId: string | null; // provider-specific sender id, if known
  body: string; // primary text; may be empty for non-text kinds
  timestamp: string; // RFC-3339 - mandatory and used as the `before` cursor
  isOutbound: boolean;
  kind: string;
  /**
   * Configured provider instance that owns the message (IRISC-40). Empty when
   * the record predates per-instance ownership; the live thread list uses it
   * to keep a filtered view from applying another source's event.
   */
  providerInstance: string;
}

export class MessageRefinementError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "MessageRefinementError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function refineMessage(raw: unknown): IrisMessage {
  const r = raw as Record<string, unknown>;

  // Mandatory: id
  if (typeof r.id !== "string" || r.id.length === 0) {
    throw new MessageRefinementError(
      `Message missing required field 'id': got ${JSON.stringify(r.id)}`
    );
  }

  // Mandatory: thread_id
  if (typeof r.thread_id !== "string" || r.thread_id.length === 0) {
    throw new MessageRefinementError(
      `Message missing required field 'thread_id': got ${JSON.stringify(r.thread_id)}`
    );
  }

  // Mandatory: source
  if (typeof r.source !== "string" || r.source.length === 0) {
    throw new MessageRefinementError(
      `Message missing required field 'source': got ${JSON.stringify(r.source)}`
    );
  }

  // Mandatory: body (an empty string is legal for non-text kinds)
  if (typeof r.body !== "string") {
    throw new MessageRefinementError(
      `Message missing required field 'body': got ${JSON.stringify(r.body)}`
    );
  }

  // Mandatory: timestamp (the API's `before` paging cursor)
  if (typeof r.timestamp !== "string" || r.timestamp.length === 0) {
    throw new MessageRefinementError(
      `Message missing required field 'timestamp': got ${JSON.stringify(r.timestamp)}`
    );
  }
  const d = new Date(r.timestamp);
  if (isNaN(d.getTime())) {
    throw new MessageRefinementError(
      `Message 'timestamp' is not a valid date: ${r.timestamp}`
    );
  }

  // Mandatory: sender (an Iris Contact record)
  if (!isRecord(r.sender)) {
    throw new MessageRefinementError(
      `Message missing required field 'sender': got ${JSON.stringify(r.sender)}`
    );
  }
  const sender = r.sender;
  if (typeof sender.id !== "string" || sender.id.length === 0) {
    throw new MessageRefinementError(
      `Message 'sender' missing required field 'id': got ${JSON.stringify(sender.id)}`
    );
  }

  // Optional / nullable
  const senderName =
    typeof sender.display_name === "string" && sender.display_name.length > 0
      ? sender.display_name
      : null;
  const senderSourceId =
    typeof sender.source_id === "string" && sender.source_id.length > 0
      ? sender.source_id
      : null;
  const isOutbound = r.is_outbound === true;
  const kind = typeof r.kind === "string" && r.kind.length > 0 ? r.kind : "text";
  // The normalized message may carry the owning instance at the top level;
  // the sender contact is the documented fallback carrier.
  const providerInstance =
    typeof r.provider_instance === "string" && r.provider_instance.length > 0
      ? r.provider_instance
      : typeof sender.provider_instance === "string"
        ? sender.provider_instance
        : "";

  return {
    id: r.id,
    threadId: r.thread_id,
    source: r.source,
    senderName,
    senderSourceId,
    body: r.body,
    timestamp: r.timestamp,
    isOutbound,
    kind,
    providerInstance,
  };
}
