/**
 * Thread view: one thread's messages, oldest-to-newest, with earlier-page
 * loading through Iris's `before` timestamp cursor (IRISC-14).
 *
 * Loading / empty / error+retry mirror the threads list; an earlier-page
 * failure keeps the visible window and shows an inline error instead of
 * replacing the screen.
 */
import React from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  SafeAreaView,
} from "react-native";
import { useMessages } from "../hooks/useMessages";
import type { IrisMessage } from "../types/message";

interface Props {
  threadId: string;
  threadTitle?: string | null;
  /** Web route and native header both return to the threads list. */
  onBack?: () => void;
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function senderLabel(message: IrisMessage): string {
  if (message.isOutbound) return "You";
  return message.senderName ?? message.senderSourceId ?? message.source;
}

function MessageRow({ message }: { message: IrisMessage }) {
  return (
    <View
      style={[styles.messageRow, message.isOutbound && styles.outboundRow]}
      testID={`message-row-${message.id}`}
      accessibilityRole="text"
      accessibilityLabel={`${senderLabel(message)}: ${message.body}`}
    >
      <View style={styles.messageMeta}>
        <Text style={styles.senderText} numberOfLines={1}>
          {senderLabel(message)}
        </Text>
        <Text style={styles.timeText}>{formatTimestamp(message.timestamp)}</Text>
      </View>
      <Text style={styles.bodyText}>{message.body}</Text>
    </View>
  );
}

export default function ThreadMessagesScreen({
  threadId,
  threadTitle,
  onBack,
}: Props) {
  const { state, load, loadEarlier } = useMessages(threadId);

  React.useEffect(() => {
    load();
  }, [load]);

  const handleRetry = React.useCallback(() => {
    load();
  }, [load]);

  const handleLoadEarlier = React.useCallback(() => {
    if (state.status === "loaded" && state.nextBefore) {
      loadEarlier();
    }
  }, [state, loadEarlier]);

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={onBack}
          testID="back-button"
          accessibilityRole="button"
          accessibilityLabel="Back to threads"
          style={styles.backBtn}
        >
          <Text style={styles.backBtnText}>‹ Threads</Text>
        </TouchableOpacity>
        <Text
          style={styles.headerTitle}
          numberOfLines={1}
          accessibilityRole="header"
          accessibilityLabel={threadTitle ?? "Messages"}
        >
          {threadTitle ?? "Messages"}
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      {/* Loading */}
      {state.status === "loading" && (
        <View style={styles.center} testID="messages-loading">
          <ActivityIndicator size="large" color="#6366f1" />
          <Text style={styles.loadingText}>Loading messages…</Text>
        </View>
      )}

      {/* Error (full-page: unauthorized or network) */}
      {state.status === "error" && (
        <View style={styles.center} testID="messages-error-view">
          <Text
            style={styles.errorText}
            testID="messages-error-message"
            accessibilityRole="alert"
          >
            {state.message}
          </Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={handleRetry}
            testID="messages-retry-button"
            accessibilityRole="button"
          >
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Empty */}
      {state.status === "loaded" && state.messages.length === 0 && (
        <View style={styles.center} testID="messages-empty-view">
          <Text style={styles.emptyText}>No messages in this thread</Text>
        </View>
      )}

      {/* Message list — oldest at the top, newest at the bottom. */}
      {state.status === "loaded" && state.messages.length > 0 && (
        <FlatList
          data={state.messages}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <MessageRow message={item} />}
          testID="messages-list"
          ListHeaderComponent={
            <>
              {state.loadEarlierError && (
                <Text
                  style={styles.loadEarlierError}
                  testID="load-earlier-error"
                  accessibilityRole="alert"
                >
                  {state.loadEarlierError}
                </Text>
              )}
              {state.nextBefore ? (
                <TouchableOpacity
                  style={styles.loadEarlierBtn}
                  onPress={handleLoadEarlier}
                  testID="load-earlier-button"
                  accessibilityRole="button"
                >
                  <Text style={styles.loadEarlierText}>Load earlier messages</Text>
                </TouchableOpacity>
              ) : null}
            </>
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0f172a",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
  },
  backBtn: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    minWidth: 88,
  },
  backBtnText: {
    color: "#818cf8",
    fontSize: 14,
    fontWeight: "600",
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    color: "#f8fafc",
    marginHorizontal: 8,
  },
  headerSpacer: {
    minWidth: 88,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
  },
  loadingText: {
    color: "#64748b",
    marginTop: 12,
    fontSize: 14,
  },
  errorText: {
    color: "#f87171",
    fontSize: 15,
    marginBottom: 16,
    textAlign: "center",
  },
  retryBtn: {
    backgroundColor: "#6366f1",
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: 8,
  },
  retryText: {
    color: "#fff",
    fontWeight: "600",
    fontSize: 14,
  },
  emptyText: {
    color: "#f8fafc",
    fontSize: 17,
    fontWeight: "600",
  },
  messageRow: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
    alignItems: "flex-start",
  },
  outboundRow: {
    backgroundColor: "#111c33",
  },
  messageMeta: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignSelf: "stretch",
    marginBottom: 4,
  },
  senderText: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
    marginRight: 8,
  },
  timeText: {
    color: "#475569",
    fontSize: 11,
  },
  bodyText: {
    color: "#f8fafc",
    fontSize: 15,
    lineHeight: 20,
  },
  loadEarlierError: {
    color: "#f87171",
    fontSize: 13,
    textAlign: "center",
    margin: 12,
  },
  loadEarlierBtn: {
    margin: 16,
    padding: 12,
    backgroundColor: "#1e293b",
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
  },
  loadEarlierText: {
    color: "#6366f1",
    fontWeight: "600",
    fontSize: 14,
  },
});
