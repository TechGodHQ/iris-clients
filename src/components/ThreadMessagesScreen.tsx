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
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  TextInput,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMessages } from "../hooks/useMessages";
import { useLiveEvents } from "../hooks/useLiveEvents";
import { MESSAGE_PAGE_SIZE } from "../lib/iris-api";
import type { IrisMessage } from "../types/message";

interface Props {
  threadId: string;
  threadTitle?: string | null;
  /**
   * Exact configured instance the thread was opened from (IRISC-40). Sent on
   * message load and on reply so two mailboxes holding one thread id stay
   * distinct.
   */
  providerInstance?: string | null;
  /** Web route and native header both return to the threads list. */
  onBack?: () => void;
}

/**
 * Keyboard avoidance (IRISC-31): pad on iOS, resize on Android — the same
 * rule the gateway settings screen already uses. Exported so the unit suite
 * can assert the behaviour the component computes per platform.
 */
export function keyboardAvoidingBehavior(os: string): "padding" | "height" {
  return os === "ios" ? "padding" : "height";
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
  providerInstance,
  onBack,
}: Props) {
  const { state, load, loadEarlier, send, sendStatus, sendError, applyMessage } =
    useMessages(threadId, providerInstance ?? undefined);
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = React.useState("");
  const sending = sendStatus === "sending";
  const canSend = !sending && draft.trim().length > 0;
  const keyboardBehavior = keyboardAvoidingBehavior(Platform.OS);

  React.useEffect(() => {
    load();
  }, [load]);

  // Live events for this thread append without a reload; an expired cursor or
  // dropped buffer triggers the full load. The stream starts only after the
  // initial load effect so the first window and the subscription are ordered.
  useLiveEvents({ threadId, onMessage: applyMessage, onReload: load });

  const handleRetry = React.useCallback(() => {
    load();
  }, [load]);

  const handleRefresh = React.useCallback(() => {
    void load();
  }, [load]);

  const handleLoadEarlier = React.useCallback(() => {
    if (state.status === "loaded" && state.nextBefore) {
      loadEarlier();
    }
  }, [state, loadEarlier]);

  const handleSend = React.useCallback(async () => {
    const body = draft.trim();
    if (!body || sending) return;
    const ok = await send(body);
    // Failure keeps the typed text so the user can retry; success clears it.
    if (ok) setDraft("");
  }, [draft, sending, send]);

  return (
    <View
      testID="thread-messages-screen"
      style={[
        styles.container,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}
    >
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
        <TouchableOpacity
          onPress={handleRefresh}
          testID="refresh-thread-button"
          accessibilityRole="button"
          accessibilityLabel="Refresh messages"
          style={styles.refreshBtn}
        >
          <Text style={styles.refreshBtnText}>Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Message list and compose bar share one keyboard-aware container so
          the list shrinks and the composer stays above the keyboard. */}
      <KeyboardAvoidingView
        testID="thread-keyboard-avoiding"
        style={styles.keyboardArea}
        behavior={keyboardBehavior}
      >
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
            style={styles.list}
            initialNumToRender={MESSAGE_PAGE_SIZE}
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

        {/* Compose — text only; the window stays visible on failure. */}
        {state.status === "loaded" && (
          <View style={styles.composeBar} testID="compose-bar">
            {sendError && (
              <Text
                style={styles.sendErrorText}
                testID="send-error"
                accessibilityRole="alert"
              >
                {sendError}
              </Text>
            )}
            <View style={styles.composeRow}>
              <TextInput
                style={styles.composeInput}
                value={draft}
                onChangeText={setDraft}
                placeholder="Write a message…"
                placeholderTextColor="#64748b"
                multiline
                editable={!sending}
                testID="compose-input"
                accessibilityLabel="Message text"
              />
              <TouchableOpacity
                style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
                onPress={handleSend}
                disabled={!canSend}
                testID="send-button"
                accessibilityRole="button"
                accessibilityLabel="Send message"
                accessibilityState={{ disabled: !canSend, busy: sending }}
              >
                {sending ? (
                  <ActivityIndicator
                    size="small"
                    color="#fff"
                    testID="send-progress"
                  />
                ) : (
                  <Text style={styles.sendText}>Send</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
    </View>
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
  refreshBtn: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    minWidth: 88,
    alignItems: "flex-end",
  },
  refreshBtnText: {
    color: "#818cf8",
    fontSize: 14,
    fontWeight: "600",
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
  keyboardArea: {
    flex: 1,
  },
  list: {
    flex: 1,
  },
  composeBar: {
    borderTopWidth: 1,
    borderTopColor: "#1e293b",
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: "#0f172a",
  },
  composeRow: {
    flexDirection: "row",
    alignItems: "flex-end",
  },
  composeInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    backgroundColor: "#1e293b",
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#334155",
    color: "#f8fafc",
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 15,
    marginRight: 8,
  },
  sendBtn: {
    backgroundColor: "#6366f1",
    borderRadius: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    minWidth: 72,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnDisabled: {
    opacity: 0.5,
  },
  sendText: {
    color: "#fff",
    fontWeight: "700",
    fontSize: 14,
  },
  sendErrorText: {
    color: "#f87171",
    fontSize: 13,
    marginBottom: 8,
  },
});
