/**
 * @jest-environment jsdom
 *
 * Unit tests for the contacts hook (IRISC-15): loading / empty / error+retry
 * states, contact-ID pagination, preserved-row load-more errors, the in-flight
 * guard and stale-response protection.
 */
import { renderHook, act } from "@testing-library/react";
import {
  useContacts,
  GENERIC_CONTACTS_ERROR,
  GENERIC_CONTACTS_MORE_ERROR,
} from "../../src/hooks/useContacts";
import { fetchContactPage } from "../../src/lib/iris-api";
import type { ContactPage } from "../../src/lib/iris-api";
import type { IrisContact } from "../../src/types/contact";

jest.mock("../../src/lib/iris-api", () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number) {
      super(`HTTP ${status}`);
      this.name = "ApiError";
      this.status = status;
    }
  }
  return { fetchContactPage: jest.fn(), ApiError };
});

const mockFetchContactPage =
  fetchContactPage as jest.MockedFunction<typeof fetchContactPage>;

const makeContact = (i: number): IrisContact => ({
  id: `6f1a2b3c-4d5e-4f60-8a9b-${String(i).padStart(12, "0")}`,
  source: i % 2 === 0 ? "gmail" : "imap",
  providerInstance:
    i % 2 === 0 ? "pilot@example.invalid" : "imap@example.invalid",
  sourceId: `contact-${String(i).padStart(2, "0")}`,
  displayName: i === 0 ? null : `Contact ${String(i).padStart(2, "0")}`,
  avatarUrl: null,
});

const PAGE1 = Array.from({ length: 20 }, (_, i) => makeContact(i));
const PAGE2 = Array.from({ length: 5 }, (_, i) => makeContact(20 + i));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockFetchContactPage.mockReset();
});

describe("useContacts", () => {
  it("starts idle", () => {
    const { result } = renderHook(() => useContacts());
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("loads contacts: loading -> loaded", async () => {
    const pending = deferred<ContactPage>();
    mockFetchContactPage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useContacts());

    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.load();
    });
    expect(result.current.state).toEqual({ status: "loading" });

    await act(async () => {
      pending.resolve({ contacts: PAGE1, nextCursor: "cursor-id" });
      await loadPromise;
    });

    expect(mockFetchContactPage).toHaveBeenCalledWith();
    expect(result.current.state).toEqual({
      status: "loaded",
      contacts: PAGE1,
      nextCursor: "cursor-id",
      loadMoreError: null,
    });
  });

  it("shows the empty state when no contacts exist", async () => {
    mockFetchContactPage.mockResolvedValue({ contacts: [], nextCursor: null });
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });

    expect(result.current.state).toEqual({
      status: "loaded",
      contacts: [],
      nextCursor: null,
      loadMoreError: null,
    });
  });

  it("reports a generic error and recovers on retry", async () => {
    mockFetchContactPage.mockRejectedValueOnce(new Error("fixture detail"));
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state).toEqual({
      status: "error",
      message: GENERIC_CONTACTS_ERROR,
    });

    mockFetchContactPage.mockResolvedValueOnce({
      contacts: [makeContact(0)],
      nextCursor: null,
    });
    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state.status).toBe("loaded");
  });

  it("maps a 403 to the device-not-allowed message", async () => {
    const { ApiError: MockApiError } = jest.requireMock(
      "../../src/lib/iris-api"
    ) as { ApiError: new (status: number) => Error };
    mockFetchContactPage.mockRejectedValue(new MockApiError(403));
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });

    expect(result.current.state.status).toBe("error");
    if (result.current.state.status === "error") {
      expect(result.current.state.message).toContain("isn't allowed");
      expect(result.current.state.message).toContain("tailnet");
    }
  });

  it("loads the next page with the contact-ID cursor and appends it", async () => {
    const cursor = PAGE1[PAGE1.length - 1].id;
    mockFetchContactPage
      .mockResolvedValueOnce({ contacts: PAGE1, nextCursor: cursor })
      .mockResolvedValueOnce({ contacts: PAGE2, nextCursor: null });
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });
    expect(result.current.state.status).toBe("loaded");
    if (result.current.state.status !== "loaded") return;
    expect(result.current.state.nextCursor).toBe(cursor);

    await act(async () => {
      await result.current.loadMore(cursor);
    });

    expect(mockFetchContactPage).toHaveBeenNthCalledWith(2, cursor);
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.contacts.map((c) => c.id)).toEqual(
      [...PAGE1, ...PAGE2].map((c) => c.id)
    );
    expect(result.current.state.nextCursor).toBeNull();
  });

  it("deduplicates a contact repeated across the page boundary", async () => {
    const cursor = PAGE1[PAGE1.length - 1].id;
    const overlappingPage2 = [PAGE1[PAGE1.length - 1], ...PAGE2.slice(1)];
    mockFetchContactPage
      .mockResolvedValueOnce({ contacts: PAGE1, nextCursor: cursor })
      .mockResolvedValueOnce({ contacts: overlappingPage2, nextCursor: null });
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });
    await act(async () => {
      await result.current.loadMore(cursor);
    });

    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    const ids = result.current.state.contacts.map((c) => c.id);
    expect(ids).toEqual([...PAGE1, ...PAGE2.slice(1)].map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps existing rows and reports an inline error when load-more fails", async () => {
    const cursor = PAGE1[PAGE1.length - 1].id;
    mockFetchContactPage
      .mockResolvedValueOnce({ contacts: PAGE1, nextCursor: cursor })
      .mockRejectedValueOnce(new Error("fixture detail"));
    const { result } = renderHook(() => useContacts());

    await act(async () => {
      await result.current.load();
    });
    await act(async () => {
      await result.current.loadMore(cursor);
    });

    expect(result.current.state.status).toBe("loaded");
    if (result.current.state.status !== "loaded") throw new Error("not loaded");
    expect(result.current.state.contacts).toEqual(PAGE1);
    expect(result.current.state.nextCursor).toBe(cursor);
    expect(result.current.state.loadMoreError).toBe(GENERIC_CONTACTS_MORE_ERROR);
  });

  it("ignores a second load while one is in flight", async () => {
    const pending = deferred<ContactPage>();
    mockFetchContactPage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useContacts());

    let first!: Promise<void>;
    act(() => {
      first = result.current.load();
      void result.current.load();
    });

    expect(mockFetchContactPage).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ contacts: [], nextCursor: null });
      await first;
    });
  });

  it("ignores a stale response after reset", async () => {
    const pending = deferred<ContactPage>();
    mockFetchContactPage.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useContacts());

    let loadPromise!: Promise<void>;
    act(() => {
      loadPromise = result.current.load();
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.state).toEqual({ status: "idle" });

    await act(async () => {
      pending.resolve({ contacts: PAGE1, nextCursor: "cursor-id" });
      await loadPromise;
    });

    // The resolved stale window must not replace the reset state.
    expect(result.current.state).toEqual({ status: "idle" });
  });
});
