/**
 * Unit tests for contact refinement (IRISC-15) — RED/GREEN.
 */
import { refineContact, ContactRefinementError } from "../../src/types/contact";

// Synthetic test UUIDs — no real people or addresses
const UUID_A = "6f1a2b3c-4d5e-4f60-8a9b-000000000001";

const validContact = (overrides: Record<string, unknown> = {}) => ({
  id: UUID_A,
  source: "gmail",
  provider_instance: "pilot@example.invalid",
  source_id: "contact-01",
  display_name: "Pilot Example",
  avatar_url: "https://avatars.example.invalid/c/01.png",
  metadata: null,
  ...overrides,
});

describe("refineContact", () => {
  it("refines a complete valid contact record", () => {
    const c = refineContact(validContact() as Record<string, unknown>);
    expect(c.id).toBe(UUID_A);
    expect(c.source).toBe("gmail");
    expect(c.providerInstance).toBe("pilot@example.invalid");
    expect(c.sourceId).toBe("contact-01");
    expect(c.displayName).toBe("Pilot Example");
    expect(c.avatarUrl).toBe("https://avatars.example.invalid/c/01.png");
  });

  it("handles a null display_name and null avatar_url", () => {
    const c = refineContact(
      validContact({ display_name: null, avatar_url: null }) as Record<string, unknown>
    );
    expect(c.displayName).toBeNull();
    expect(c.avatarUrl).toBeNull();
  });

  it("treats an empty display_name as absent (UI falls back to source_id)", () => {
    const c = refineContact(
      validContact({ display_name: "" }) as Record<string, unknown>
    );
    expect(c.displayName).toBeNull();
  });

  it("handles an absent optional provider_instance with empty-string fallback", () => {
    const raw = validContact();
    delete (raw as Record<string, unknown>).provider_instance;
    const c = refineContact(raw as Record<string, unknown>);
    expect(c.providerInstance).toBe("");
  });

  it("handles absent optional display_name and avatar_url", () => {
    const raw = validContact();
    delete (raw as Record<string, unknown>).display_name;
    delete (raw as Record<string, unknown>).avatar_url;
    const c = refineContact(raw as Record<string, unknown>);
    expect(c.displayName).toBeNull();
    expect(c.avatarUrl).toBeNull();
  });

  // Mandatory field rejection tests

  it("rejects a record with missing id", () => {
    const raw = validContact();
    delete (raw as Record<string, unknown>).id;
    expect(() => refineContact(raw as Record<string, unknown>)).toThrow(
      ContactRefinementError
    );
  });

  it("rejects a record with empty string id", () => {
    expect(() =>
      refineContact(validContact({ id: "" }) as Record<string, unknown>)
    ).toThrow(ContactRefinementError);
  });

  it("rejects a record with numeric id (no coercion)", () => {
    expect(() =>
      refineContact(validContact({ id: 12345 }) as Record<string, unknown>)
    ).toThrow(ContactRefinementError);
  });

  it("rejects a record with missing source", () => {
    const raw = validContact();
    delete (raw as Record<string, unknown>).source;
    expect(() => refineContact(raw as Record<string, unknown>)).toThrow(
      ContactRefinementError
    );
  });

  it("rejects a record with empty source", () => {
    expect(() =>
      refineContact(validContact({ source: "" }) as Record<string, unknown>)
    ).toThrow(ContactRefinementError);
  });

  it("rejects a record with missing source_id", () => {
    const raw = validContact();
    delete (raw as Record<string, unknown>).source_id;
    expect(() => refineContact(raw as Record<string, unknown>)).toThrow(
      ContactRefinementError
    );
  });

  it("rejects a record with empty source_id", () => {
    expect(() =>
      refineContact(validContact({ source_id: "" }) as Record<string, unknown>)
    ).toThrow(ContactRefinementError);
  });

  it("rejects a record with a non-string source_id", () => {
    expect(() =>
      refineContact(validContact({ source_id: 42 }) as Record<string, unknown>)
    ).toThrow(ContactRefinementError);
  });
});
