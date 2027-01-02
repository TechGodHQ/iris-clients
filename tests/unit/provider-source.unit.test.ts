/**
 * Unit tests for the source-filter building blocks (IRISC-40): the guarded
 * provider-descriptor refinement, the picker grouping, the in-memory active
 * source and the live-event source match rules.
 */
import {
  refineProvider,
  ProviderRefinementError,
} from "../../src/types/provider";
import {
  groupProviders,
  providerDisplayName,
  providerTypeLabel,
} from "../../src/lib/provider-groups";
import {
  classifyMessageSource,
  getSelectedSource,
  normalizeSource,
  resetSelectedSource,
  setSelectedSource,
} from "../../src/lib/source-filter";
import { matchesThread } from "../../src/lib/live-updates";
import type { IrisMessage } from "../../src/types/message";
import type { IrisThread } from "../../src/types/thread";

const descriptor = (overrides: Record<string, unknown> = {}) => ({
  id: "work@example.invalid",
  name: "Work mail",
  provider_type: "email",
  capabilities: ["send", "attachments"],
  ...overrides,
});

function thread(overrides: Partial<IrisThread> = {}): IrisThread {
  return {
    id: "550e8400-e29b-41d4-a716-000000000001",
    source: "email",
    provider_instance: "work@example.invalid",
    title: "Thread",
    last_message_at: "2026-12-31T00:00:00.000Z",
    unread_count: 0,
    ...overrides,
  };
}

function message(overrides: Partial<IrisMessage> = {}): IrisMessage {
  return {
    id: "7c9e6679-7425-40de-944b-000000000001",
    threadId: "550e8400-e29b-41d4-a716-000000000001",
    source: "email",
    senderName: "Sender",
    senderSourceId: "work@example.invalid",
    body: "Live message",
    timestamp: "2026-12-31T00:00:01.000Z",
    isOutbound: false,
    kind: "text",
    providerInstance: "work@example.invalid",
    ...overrides,
  };
}

describe("refineProvider (IRISC-40)", () => {
  it("maps the generated descriptor to the picker shape", () => {
    expect(refineProvider(descriptor() as never)).toEqual({
      id: "work@example.invalid",
      name: "Work mail",
      providerType: "email",
      capabilities: ["send", "attachments"],
    });
  });

  it("keeps a descriptor whose name is empty (the picker falls back to id)", () => {
    expect(refineProvider(descriptor({ name: "" }) as never).name).toBe("");
  });

  it("rejects a record without an id", () => {
    expect(() => refineProvider(descriptor({ id: "" }) as never)).toThrow(
      ProviderRefinementError
    );
  });

  it("rejects a record without a provider_type", () => {
    expect(() =>
      refineProvider(descriptor({ provider_type: undefined }) as never)
    ).toThrow(ProviderRefinementError);
  });

  it("drops non-string capabilities instead of trusting the array", () => {
    expect(
      refineProvider(descriptor({ capabilities: ["send", 4, null] }) as never)
        .capabilities
    ).toEqual(["send"]);
  });
});

describe("groupProviders (IRISC-40)", () => {
  const work = refineProvider(descriptor() as never);
  const shop = refineProvider(
    descriptor({ id: "shop@example.invalid", name: "Shop mail" }) as never
  );
  const telegram = refineProvider(
    descriptor({
      id: "telegram-main",
      name: "Telegram",
      provider_type: "telegram",
      capabilities: ["send"],
    }) as never
  );

  it("groups by provider type in listProviders() order", () => {
    const groups = groupProviders([work, shop, telegram]);
    expect(groups.map((group) => group.type)).toEqual(["email", "telegram"]);
    expect(groups[0].providers.map((provider) => provider.id)).toEqual([
      "work@example.invalid",
      "shop@example.invalid",
    ]);
    expect(groups.map((group) => group.label)).toEqual(["Email", "Telegram"]);
  });

  it("labels unknown types by capitalizing them", () => {
    expect(providerTypeLabel("signal")).toBe("Signal");
    expect(providerTypeLabel("")).toBe("Other");
  });

  it("falls back to the instance id when the display name is empty", () => {
    expect(
      providerDisplayName(
        refineProvider(descriptor({ name: "" }) as never)
      )
    ).toBe("work@example.invalid");
  });
});

describe("source-filter memory (IRISC-40)", () => {
  beforeEach(() => resetSelectedSource());
  afterEach(() => resetSelectedSource());

  it("starts unfiltered and normalizes empty ids to All", () => {
    expect(getSelectedSource()).toBeNull();
    expect(normalizeSource("")).toBeNull();
    expect(normalizeSource(undefined)).toBeNull();
    expect(normalizeSource("work@example.invalid")).toBe("work@example.invalid");
  });

  it("remembers a selection until it is cleared", () => {
    setSelectedSource("work@example.invalid");
    expect(getSelectedSource()).toBe("work@example.invalid");
    setSelectedSource(null);
    expect(getSelectedSource()).toBeNull();
  });
});

describe("classifyMessageSource (IRISC-40)", () => {
  it("accepts every event while unfiltered", () => {
    expect(classifyMessageSource(message(), null)).toBe("match");
  });

  it("accepts only the active instance's events", () => {
    expect(classifyMessageSource(message(), "work@example.invalid")).toBe(
      "match"
    );
    expect(
      classifyMessageSource(
        message({ providerInstance: "shop@example.invalid" }),
        "work@example.invalid"
      )
    ).toBe("other");
  });

  it("marks an unattributed event as unknown while filtered", () => {
    // Not `other`: without an owning instance the record may belong to the
    // active source, so the list must refresh through its filtered read rather
    // than drop the event or apply it blindly.
    expect(
      classifyMessageSource(
        message({ providerInstance: "" }),
        "work@example.invalid"
      )
    ).toBe("unknown");
  });
});

describe("matchesThread (IRISC-40)", () => {
  it("matches one row by id and instance", () => {
    expect(matchesThread(thread(), message())).toBe(true);
    expect(
      matchesThread(
        thread({ provider_instance: "shop@example.invalid" }),
        message()
      )
    ).toBe(false);
  });

  it("keeps the id-only match for a legacy record without an instance", () => {
    expect(
      matchesThread(thread({ provider_instance: "" }), message())
    ).toBe(true);
    expect(
      matchesThread(thread(), message({ providerInstance: "" }))
    ).toBe(true);
  });
});
