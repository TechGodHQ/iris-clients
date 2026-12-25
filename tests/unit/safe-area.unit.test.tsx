/**
 * Unit tests for the Android status-bar overlap fix (IRISC-30): with a
 * controlled SafeAreaProvider metric, every screen offsets its container by
 * the top inset (so the header sits below the status bar) and by the bottom
 * inset (so the compose bar stays reachable).
 */
import React from "react";
import { StyleSheet } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";
import ThreadsScreen from "../../src/components/ThreadsScreen";
import ThreadMessagesScreen from "../../src/components/ThreadMessagesScreen";
import ContactsScreen from "../../src/components/ContactsScreen";

jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default,
);

jest.mock("../../src/hooks/useLiveEvents", () => ({
  useLiveEvents: jest.fn(),
}));

// The layout assertions never call the Iris API; stub the module so the
// generated SDK's ESM build is not loaded in the jest transform.
jest.mock("../../src/lib/iris-api", () => ({
  MESSAGE_PAGE_SIZE: 50,
}));

jest.mock("../../src/hooks/useThreads", () => ({
  useThreads: () => ({
    state: {
      status: "loaded",
      threads: [],
      nextCursor: null,
      loadMoreError: null,
    },
    load: jest.fn(),
    loadMore: jest.fn(),
    refresh: jest.fn(),
    applyMessage: jest.fn(),
  }),
}));

jest.mock("../../src/hooks/useMessages", () => ({
  useMessages: () => ({
    state: {
      status: "loaded",
      messages: [],
      nextBefore: null,
      loadEarlierError: null,
    },
    load: jest.fn(),
    loadEarlier: jest.fn(),
    send: jest.fn(),
    sendStatus: "idle",
    sendError: null,
    applyMessage: jest.fn(),
  }),
}));

jest.mock("../../src/hooks/useContacts", () => ({
  useContacts: () => ({
    state: {
      status: "loaded",
      contacts: [],
      nextCursor: null,
      loadMoreError: null,
    },
    load: jest.fn(),
    loadMore: jest.fn(),
  }),
}));

const METRICS = {
  frame: { x: 0, y: 0, width: 412, height: 915 },
  insets: { top: 47, bottom: 34, left: 0, right: 0 },
};

function renderScreen(element: React.ReactElement): ReactTestRenderer {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = create(
      <SafeAreaProvider initialMetrics={METRICS}>{element}</SafeAreaProvider>,
    );
  });
  if (!tree) throw new Error("screen did not render");
  return tree;
}

function containerStyle(tree: ReactTestRenderer, testID: string) {
  const node = tree.root.findByProps({ testID });
  return StyleSheet.flatten(node.props.style as never) as Record<
    string,
    unknown
  >;
}

describe("safe-area header offset (IRISC-30)", () => {
  it("offsets the threads screen by the top and bottom insets", () => {
    const tree = renderScreen(<ThreadsScreen />);
    const style = containerStyle(tree, "threads-screen");
    expect(style.paddingTop).toBe(47);
    expect(style.paddingBottom).toBe(34);
  });

  it("offsets the contacts screen by the top and bottom insets", () => {
    const tree = renderScreen(<ContactsScreen />);
    const style = containerStyle(tree, "contacts-screen");
    expect(style.paddingTop).toBe(47);
    expect(style.paddingBottom).toBe(34);
  });

  it("offsets the thread view header and compose bar by the insets", () => {
    const tree = renderScreen(
      <ThreadMessagesScreen threadId="550e8400-e29b-41d4-a716-000000000001" />,
    );
    const style = containerStyle(tree, "thread-messages-screen");
    expect(style.paddingTop).toBe(47);
    expect(style.paddingBottom).toBe(34);
  });
});
