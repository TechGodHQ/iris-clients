/**
 * Guarded refinement of the opaque Contact record from @techgod/iris-client.
 *
 * Iris guarantees `id`, `source` and `source_id` on every normalized contact;
 * `provider_instance`, `display_name` and `avatar_url` are optional. A record
 * missing a mandatory field (or carrying a non-string id) is rejected with a
 * typed error so malformed provider data surfaces before it reaches the UI —
 * the same contract `refineThread`/`refineMessage` apply to their records.
 */
import type { Contact } from "@techgod/iris-client";

export interface IrisContact {
  id: string; // UUID - mandatory
  source: string; // provider type - mandatory
  providerInstance: string; // may be absent on legacy records
  sourceId: string; // provider-specific identifier - mandatory
  displayName: string | null;
  avatarUrl: string | null;
}

export class ContactRefinementError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ContactRefinementError";
  }
}

export function refineContact(raw: Contact): IrisContact {
  const r = raw as Record<string, unknown>;

  // Mandatory: id
  if (typeof r.id !== "string" || r.id.length === 0) {
    throw new ContactRefinementError(
      `Contact missing required field 'id': got ${JSON.stringify(r.id)}`
    );
  }

  // Mandatory: source
  if (typeof r.source !== "string" || r.source.length === 0) {
    throw new ContactRefinementError(
      `Contact missing required field 'source': got ${JSON.stringify(r.source)}`
    );
  }

  // Mandatory: source_id
  if (typeof r.source_id !== "string" || r.source_id.length === 0) {
    throw new ContactRefinementError(
      `Contact missing required field 'source_id': got ${JSON.stringify(r.source_id)}`
    );
  }

  // Optional / nullable
  const providerInstance =
    typeof r.provider_instance === "string" ? r.provider_instance : "";
  const displayName =
    typeof r.display_name === "string" && r.display_name.length > 0
      ? r.display_name
      : null;
  const avatarUrl =
    typeof r.avatar_url === "string" && r.avatar_url.length > 0
      ? r.avatar_url
      : null;

  return {
    id: r.id,
    source: r.source,
    providerInstance,
    sourceId: r.source_id,
    displayName,
    avatarUrl,
  };
}
