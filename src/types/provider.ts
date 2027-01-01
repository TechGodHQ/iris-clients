/**
 * Guarded refinement of the generated ProviderDescriptor record
 * (@techgod/iris-client 0.5.1) for the source filter (IRISC-40).
 *
 * Iris returns one descriptor per configured provider instance: the opaque
 * instance id, a display name, the static provider type and its capabilities.
 * No credentials, usernames, addresses or hosts are returned. A record missing
 * the mandatory fields is rejected with a typed error so a malformed picker
 * entry never reaches the UI.
 */

export interface IrisProvider {
  /** Configured instance id; the exact `provider_instance` value Iris accepts. */
  id: string;
  /** Human display name for the picker; "" falls back to the id in the UI. */
  name: string;
  /** Static provider type ("email", "telegram", ...); used to group the picker. */
  providerType: string;
  capabilities: string[];
}

export class ProviderRefinementError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ProviderRefinementError";
  }
}

export function refineProvider(raw: unknown): IrisProvider {
  const r = raw as unknown as Record<string, unknown>;

  // Mandatory: id
  if (typeof r.id !== "string" || r.id.length === 0) {
    throw new ProviderRefinementError(
      `Provider missing required field 'id': got ${JSON.stringify(r.id)}`
    );
  }

  // Mandatory: name (the API always declares it; empty text falls back to id)
  if (typeof r.name !== "string") {
    throw new ProviderRefinementError(
      `Provider missing required field 'name': got ${JSON.stringify(r.name)}`
    );
  }

  // Mandatory: provider_type (the picker groups by it)
  if (typeof r.provider_type !== "string" || r.provider_type.length === 0) {
    throw new ProviderRefinementError(
      `Provider missing required field 'provider_type': got ${JSON.stringify(r.provider_type)}`
    );
  }

  const capabilities = Array.isArray(r.capabilities)
    ? r.capabilities.filter(
        (capability): capability is string => typeof capability === "string"
      )
    : [];

  return {
    id: r.id,
    name: r.name,
    providerType: r.provider_type,
    capabilities,
  };
}
