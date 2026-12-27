/**
 * Unit tests for the Android keyboard-overlap fix (IRISC-31): the thread view
 * wraps its message list and compose bar in one keyboard-aware container whose
 * behaviour is computed per platform (padding on iOS, height elsewhere), and
 * the gateway settings screen keeps its KeyboardAvoidingView.
 */
import React from "react";
import { KeyboardAvoidingView, Platform, StyleSheet } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";
import ThreadMessagesScreen, {
  keyboardAvoidingBehavior,
} from "../../src/components/ThreadMessagesScreen";
import GatewaySettingsScreen from "../../src/components/GatewaySettingsScreen";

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

jest.mock("../../src/lib/gateway", () => ({
  storeGatewayUrl: jest.fn(),
}));

jest.mock("../../src/hooks/useMessages", () => ({
  useMessages: () => ({
    state: {
      status: "loaded",
      messages: [
        {
          id: "message-1",
          threadId: "550e8400-e29b-41d4-a716-000000000001",
          body: "Hello from the fixture",
          timestamp: "2026-12-27T12:00:00.000Z",
          isOutbound: false,
          source: "imessage",
          senderName: "Fixture",
          senderSourceId: null,
        },
      ],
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

function keyboardContainer(tree: ReactTestRenderer) {
  const matches = tree.root.findAll(
    (node) =>
      node.props.testID === "thread-keyboard-avoiding" &&
      typeof node.props.behavior === "string",
  );
  expect(matches.length).toBeGreaterThan(0);
  return matches[0];
}

describe("keyboard avoidance (IRISC-31)", () => {
  it("computes padding on iOS and height elsewhere", () => {
    expect(keyboardAvoidingBehavior("ios")).toBe("padding");
    expect(keyboardAvoidingBehavior("android")).toBe("height");
    expect(keyboardAvoidingBehavior("web")).toBe("height");
  });

  it("renders the computed behaviour on the thread container", () => {
    const tree = renderScreen(
      <ThreadMessagesScreen threadId="550e8400-e29b-41d4-a716-000000000001" />,
    );
    const container = keyboardContainer(tree);
    expect(container.props.behavior).toBe(
      Platform.OS === "ios" ? "padding" : "height",
    );
  });

  it("contains the message list and the compose bar", () => {
    const tree = renderScreen(
      <ThreadMessagesScreen threadId="550e8400-e29b-41d4-a716-000000000001" />,
    );
    const container = keyboardContainer(tree);
    expect(
      container.findAllByProps({ testID: "messages-list" }).length,
    ).toBeGreaterThan(0);
    expect(
      container.findAllByProps({ testID: "compose-bar" }).length,
    ).toBeGreaterThan(0);
  });

  it("does not absolutely position the compose bar over the list", () => {
    const tree = renderScreen(
      <ThreadMessagesScreen threadId="550e8400-e29b-41d4-a716-000000000001" />,
    );
    const composeBar = tree.root.findByProps({ testID: "compose-bar" });
    const style = StyleSheet.flatten(
      composeBar.props.style as never,
    ) as Record<string, unknown>;
    expect(style.position ?? "relative").not.toBe("absolute");
  });

  it("keeps the gateway settings screen's KeyboardAvoidingView", () => {
    const tree = renderScreen(
      <GatewaySettingsScreen initialUrl={null} onSaved={jest.fn()} />,
    );
    const containers = tree.root.findAllByType(KeyboardAvoidingView);
    expect(containers.length).toBeGreaterThan(0);
    expect(containers[0].props.behavior).toBe(
      Platform.OS === "ios" ? "padding" : "height",
    );
  });
});
