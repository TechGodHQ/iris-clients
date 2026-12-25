import React from "react";
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useContacts } from "../hooks/useContacts";
import type { IrisContact } from "../types/contact";

interface Props {
  /** Switches back to the threads list. */
  onOpenThreads?: () => void;
}

function providerLabel(contact: IrisContact): string {
  if (contact.providerInstance.length > 0) return contact.providerInstance;
  // Fallback when the legacy optional field is absent.
  return contact.source;
}

function ContactRow({ contact }: { contact: IrisContact }) {
  const name = contact.displayName ?? contact.sourceId;
  return (
    <View
      style={styles.row}
      testID={`contact-row-${contact.id}`}
      accessibilityLabel={`Contact ${name}`}
    >
      <View style={styles.rowMain}>
        <Text style={styles.rowName} numberOfLines={1}>
          {name}
        </Text>
        <View style={styles.rowMeta}>
          <Text style={styles.metaProvider} numberOfLines={1}>
            {providerLabel(contact)}
          </Text>
          <Text style={styles.metaSourceId} numberOfLines={1}>
            {contact.sourceId}
          </Text>
        </View>
      </View>
    </View>
  );
}

export default function ContactsScreen({ onOpenThreads }: Props) {
  const { state, load, loadMore } = useContacts();
  const insets = useSafeAreaInsets();

  React.useEffect(() => {
    load();
  }, [load]);

  const handleRetry = React.useCallback(() => {
    load();
  }, [load]);

  const handleLoadMore = React.useCallback(() => {
    if (state.status === "loaded" && state.nextCursor) {
      loadMore(state.nextCursor);
    }
  }, [state, loadMore]);

  return (
    <View
      testID="contacts-screen"
      style={[
        styles.container,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}
    >
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle} accessibilityRole="header">
          Contacts
        </Text>
        {onOpenThreads ? (
          <TouchableOpacity
            onPress={onOpenThreads}
            testID="threads-button"
            accessibilityRole="button"
            accessibilityLabel="Back to threads"
            style={styles.headerBtn}
          >
            <Text style={styles.headerBtnText}>Threads</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Loading */}
      {state.status === "loading" && (
        <View style={styles.center} testID="loading-indicator">
          <ActivityIndicator size="large" color="#6366f1" />
          <Text style={styles.loadingText}>Loading contacts…</Text>
        </View>
      )}

      {/* Error (full-page: unauthorized or network) */}
      {state.status === "error" && (
        <View style={styles.center} testID="error-view">
          <Text
            style={styles.errorText}
            testID="error-message"
            accessibilityRole="alert"
          >
            {state.message}
          </Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={handleRetry}
            testID="retry-button"
            accessibilityRole="button"
          >
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Empty */}
      {state.status === "loaded" && state.contacts.length === 0 && (
        <View style={styles.center} testID="empty-view">
          <Text style={styles.emptyText}>No contacts found</Text>
          <Text style={styles.emptySubtext}>
            Contacts appear here once your Iris instances expose them.
          </Text>
        </View>
      )}

      {/* Contact list — explicit Load more button for the browser-first pilot. */}
      {state.status === "loaded" && state.contacts.length > 0 && (
        <FlatList
          data={state.contacts}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => <ContactRow contact={item} />}
          testID="contacts-list"
          ListFooterComponent={
            <>
              {state.loadMoreError && (
                <Text
                  style={styles.loadMoreError}
                  testID="load-more-error"
                  accessibilityRole="alert"
                >
                  {state.loadMoreError}
                </Text>
              )}
              {state.nextCursor ? (
                <TouchableOpacity
                  style={styles.loadMoreBtn}
                  onPress={handleLoadMore}
                  testID="load-more-button"
                  accessibilityRole="button"
                >
                  <Text style={styles.loadMoreText}>Load more</Text>
                </TouchableOpacity>
              ) : null}
            </>
          }
        />
      )}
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
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: "700",
    color: "#f8fafc",
  },
  headerBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
  },
  headerBtnText: {
    color: "#94a3b8",
    fontSize: 13,
    fontWeight: "500",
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
    marginBottom: 10,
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
    marginBottom: 8,
  },
  emptySubtext: {
    color: "#64748b",
    fontSize: 13,
    textAlign: "center",
  },
  row: {
    flexDirection: "row",
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
  },
  rowMain: {
    flex: 1,
  },
  rowName: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "600",
    marginBottom: 4,
  },
  rowMeta: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  metaProvider: {
    color: "#64748b",
    fontSize: 12,
    flex: 1,
    marginRight: 8,
  },
  metaSourceId: {
    color: "#64748b",
    fontSize: 12,
  },
  loadMoreError: {
    color: "#f87171",
    fontSize: 13,
    textAlign: "center",
    margin: 12,
  },
  loadMoreBtn: {
    margin: 16,
    padding: 12,
    backgroundColor: "#1e293b",
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
  },
  loadMoreText: {
    color: "#6366f1",
    fontWeight: "600",
    fontSize: 14,
  },
});
