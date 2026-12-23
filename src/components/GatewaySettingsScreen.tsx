import React from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from "react-native";
import { storeGatewayUrl } from "../lib/gateway";

interface Props {
  initialUrl: string | null;
  onSaved: (url: string) => void;
  /** Present when a gateway URL is already configured (settings is optional). */
  onCancel?: () => void;
}

/**
 * Native-only settings screen for the tailnet gateway URL.
 *
 * There is deliberately no token field: the gateway holds the Iris bearer
 * token server-side and tailnet membership is the login. The URL is validated
 * (https, or http only for loopback/verified Tailscale hosts) and stored on
 * the device.
 */
export default function GatewaySettingsScreen({ initialUrl, onSaved, onCancel }: Props) {
  const [value, setValue] = React.useState(initialUrl ?? "");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSave = React.useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const cleaned = await storeGatewayUrl(value);
      onSaved(cleaned);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [value, onSaved]);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <View style={styles.card}>
        <Text style={styles.title} accessibilityRole="header">
          Gateway
        </Text>
        <Text style={styles.subtitle}>
          Enter your Iris gateway address (for example https://iris.your-tailnet.ts.net).
          The gateway holds the Iris token; no token is entered or stored here.
        </Text>

        <Text style={styles.label}>Gateway URL</Text>
        <TextInput
          style={styles.input}
          value={value}
          onChangeText={setValue}
          placeholder="https://iris.your-tailnet.ts.net"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          testID="gateway-url-input"
          onSubmitEditing={handleSave}
          returnKeyType="go"
          accessibilityLabel="Gateway URL"
        />

        {error && (
          <Text style={styles.error} testID="gateway-error" accessibilityRole="alert">
            {error}
          </Text>
        )}

        <TouchableOpacity
          style={[styles.button, loading && styles.buttonDisabled]}
          onPress={handleSave}
          disabled={loading}
          testID="gateway-save-button"
          accessibilityRole="button"
          accessibilityLabel="Save gateway URL"
        >
          {loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>Save</Text>
          )}
        </TouchableOpacity>

        {onCancel ? (
          <TouchableOpacity
            style={styles.cancelButton}
            onPress={onCancel}
            testID="gateway-cancel-button"
            accessibilityRole="button"
            accessibilityLabel="Cancel gateway settings"
          >
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        ) : null}

        <Text style={styles.attribution}>
          Powered by Iris · @techgod/iris-client v0.4.0
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0f172a",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 32,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    color: "#f8fafc",
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    color: "#94a3b8",
    marginBottom: 24,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    color: "#cbd5e1",
    marginBottom: 6,
  },
  input: {
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 8,
    color: "#f8fafc",
    padding: 12,
    fontSize: 14,
    marginBottom: 16,
    outlineColor: "#6366f1", // keyboard focus ring (web)
  } as object,
  error: {
    color: "#f87171",
    fontSize: 13,
    marginBottom: 12,
  },
  button: {
    backgroundColor: "#6366f1",
    borderRadius: 8,
    padding: 14,
    alignItems: "center",
    marginTop: 4,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 15,
  },
  cancelButton: {
    borderRadius: 8,
    padding: 12,
    alignItems: "center",
    marginTop: 10,
    borderWidth: 1,
    borderColor: "#475569",
  },
  cancelText: {
    color: "#94a3b8",
    fontSize: 14,
  },
  attribution: {
    fontSize: 11,
    color: "#475569",
    marginTop: 20,
    textAlign: "center",
  },
});
