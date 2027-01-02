/**
 * @jest-environment jsdom
 *
 * Unit tests for the source-list hook (IRISC-40): one listProviders() read and
 * a local, non-fatal degradation when the sources cannot be loaded.
 */
import { renderHook, act } from "@testing-library/react";
import {
  SOURCES_UNAVAILABLE_MESSAGE,
  useSources,
} from "../../src/hooks/useSources";
import { fetchProviderList } from "../../src/lib/iris-api";

jest.mock("../../src/lib/iris-api", () => ({
  fetchProviderList: jest.fn(),
}));

const mockFetchProviderList =
  fetchProviderList as jest.MockedFunction<typeof fetchProviderList>;

beforeEach(() => {
  mockFetchProviderList.mockReset();
});

describe("useSources (IRISC-40)", () => {
  it("loads every configured provider instance", async () => {
    mockFetchProviderList.mockResolvedValueOnce([
      {
        id: "work@example.invalid",
        name: "Work mail",
        providerType: "email",
        capabilities: ["send"],
      },
      {
        id: "telegram-main",
        name: "Telegram",
        providerType: "telegram",
        capabilities: ["send"],
      },
    ]);
    const { result } = renderHook(() => useSources());

    await act(async () => {
      await result.current.load();
    });

    expect(mockFetchProviderList).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({
      status: "loaded",
      providers: [
        {
          id: "work@example.invalid",
          name: "Work mail",
          providerType: "email",
          capabilities: ["send"],
        },
        {
          id: "telegram-main",
          name: "Telegram",
          providerType: "telegram",
          capabilities: ["send"],
        },
      ],
    });
  });

  it("degrades to local text instead of failing the threads list", async () => {
    mockFetchProviderList.mockRejectedValueOnce(new Error("remote detail"));
    const { result } = renderHook(() => useSources());

    await act(async () => {
      await result.current.load();
    });

    expect(result.current.state).toEqual({
      status: "error",
      message: SOURCES_UNAVAILABLE_MESSAGE,
    });
  });
});
