import React from "react";
import { useRouter } from "expo-router";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import GatewaySettingsScreen from "../src/components/GatewaySettingsScreen";
import ThreadsScreen from "../src/components/ThreadsScreen";
import ContactsScreen from "../src/components/ContactsScreen";
import type { IrisThread } from "../src/types/thread";
import {
  buildTimeGatewayUrl,
  loadStoredGatewayUrl,
  setGatewayUrlOverride,
} from "../src/lib/gateway";

/**
 * Entry point. There is no login step:
 * - Web is served by the tailnet gateway, so it loads threads from the same
 *   origin at /api immediately.
 * - Native resolves the gateway URL from device storage or build-time config
 *   and shows the settings screen when neither is available.
 */
export default function Index() {
  const router = useRouter();
  const native = Platform.OS !== "web";
  const [ready, setReady] = React.useState(!native);
  const [gatewayUrl, setGatewayUrl] = React.useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  // Simple in-place navigation between the two main screens (IRISC-15).
  const [view, setView] = React.useState<"threads" | "contacts">("threads");

  const handleOpenThread = React.useCallback(
    (thread: IrisThread) => {
      router.push({
        pathname: "/threads/[id]",
        params: thread.title
          ? { id: thread.id, title: thread.title }
          : { id: thread.id },
      });
    },
    [router]
  );

  React.useEffect(() => {
    if (!native) return;
    let cancelled = false;
    (async () => {
      const stored = await loadStoredGatewayUrl().catch(() => null);
      const initial = stored ?? buildTimeGatewayUrl();
      setGatewayUrlOverride(initial);
      if (!cancelled) {
        setGatewayUrl(initial);
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [native]);

  if (!ready) {
    return (
      <View style={styles.center} testID="gateway-boot">
        <ActivityIndicator size="large" color="#6366f1" />
      </View>
    );
  }

  if (native && (!gatewayUrl || settingsOpen)) {
    return (
      <GatewaySettingsScreen
        initialUrl={gatewayUrl}
        onSaved={(url) => {
          setGatewayUrl(url);
          setSettingsOpen(false);
        }}
        onCancel={
          gatewayUrl ? () => setSettingsOpen(false) : undefined
        }
      />
    );
  }

  if (view === "contacts") {
    return (
      <ContactsScreen
        key={gatewayUrl ?? "web"}
        onOpenThreads={() => setView("threads")}
      />
    );
  }

  return (
    <ThreadsScreen
      key={gatewayUrl ?? "web"}
      onOpenThread={handleOpenThread}
      onOpenContacts={() => setView("contacts")}
      onOpenSettings={native ? () => setSettingsOpen(true) : undefined}
    />
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0f172a",
  },
});
