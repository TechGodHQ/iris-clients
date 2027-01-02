import React from "react";
import {
  View,
  Text,
  FlatList,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThreads } from "../hooks/useThreads";
import { useSources, type SourcesState } from "../hooks/useSources";
import { useLiveEvents } from "../hooks/useLiveEvents";
import { groupProviders, providerDisplayName } from "../lib/provider-groups";
import type { IrisThread } from "../types/thread";

interface Props {
  /** Opens the thread route for a pressed row. */
  onOpenThread?: (thread: IrisThread) => void;
  /** Switches to the contacts list. */
  onOpenContacts?: () => void;
  /** Native only: opens the gateway URL settings screen. */
  onOpenSettings?: () => void;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    const now = new Date();
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year:
        d.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
    });
  } catch {
    return "";
  }
}

function providerLabel(thread: IrisThread): string {
  if (thread.provider_instance.length > 0) return thread.provider_instance;
  // Fallback when legacy optional field absent
  return thread.source;
}

/** One picker chip ("All" or one configured instance). */
function SourceChip({
  label,
  testID,
  active,
  onPress,
}: {
  label: string;
  testID: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[styles.chip, active && styles.chipActive]}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`Filter by ${label}`}
      accessibilityState={{ selected: active }}
      onPress={onPress}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

/**
 * Source filter (IRISC-40): "All", then every configured instance grouped by
 * provider type. The strip scrolls horizontally so ~20 instances stay usable
 * at phone width; the summary line above it always names the active filter and
 * offers a one-tap Clear.
 */
function SourceFilterBar({
  sourcesState,
  source,
  onSelect,
}: {
  sourcesState: SourcesState;
  source: string | null;
  onSelect: (providerInstance: string | null) => void;
}) {
  const groups =
    sourcesState.status === "loaded" ? groupProviders(sourcesState.providers) : [];
  const active =
    source === null
      ? null
      : groups
          .flatMap((group) => group.providers)
          .find((provider) => provider.id === source) ?? null;
  const activeLabel = source === null ? "All" : active ? providerDisplayName(active) : source;

  return (
    <View style={styles.filterArea}>
      <View style={styles.filterSummary}>
        <Text style={styles.filterSummaryText} testID="active-source-label">
          {`Source: ${activeLabel}`}
        </Text>
        {source !== null && (
          <TouchableOpacity
            style={styles.clearBtn}
            testID="clear-source-filter"
            accessibilityRole="button"
            accessibilityLabel="Clear source filter"
            onPress={() => onSelect(null)}
          >
            <Text style={styles.clearBtnText}>Clear</Text>
          </TouchableOpacity>
        )}
      </View>
      {sourcesState.status === "error" ? (
        <Text style={styles.filterError} testID="source-filter-error">
          {sourcesState.message}
        </Text>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          testID="source-filter"
          contentContainerStyle={styles.filterStrip}
        >
          <SourceChip
            label="All"
            testID="source-filter-all"
            active={source === null}
            onPress={() => onSelect(null)}
          />
          {groups.map((group) => (
            <React.Fragment key={group.type}>
              <Text style={styles.groupLabel} testID={`source-group-${group.type}`}>
                {group.label}
              </Text>
              {group.providers.map((provider) => (
                <SourceChip
                  key={provider.id}
                  label={providerDisplayName(provider)}
                  testID={`source-filter-${provider.id}`}
                  active={source === provider.id}
                  onPress={() => onSelect(provider.id)}
                />
              ))}
            </React.Fragment>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function ThreadRow({
  thread,
  onPress,
}: {
  thread: IrisThread;
  onPress?: (thread: IrisThread) => void;
}) {
  return (
    // Pressable row: opens the thread route when a handler is supplied.
    <TouchableOpacity
      style={styles.row}
      testID={`thread-row-${thread.id}`}
      accessibilityRole="button"
      accessibilityLabel={`Open thread ${thread.title ?? thread.id}`}
      onPress={onPress ? () => onPress(thread) : undefined}
      disabled={!onPress}
    >
      <View style={styles.rowMain}>
        <View style={styles.rowHeader}>
          <Text
            style={styles.rowTitle}
            numberOfLines={1}
            accessibilityLabel={thread.title ?? thread.id}
          >
            {thread.title ?? thread.id}
          </Text>
          {thread.unread_count > 0 && (
            <View
              style={styles.badge}
              testID={`thread-unread-${thread.id}`}
              accessibilityLabel={`${thread.unread_count} unread`}
            >
              <Text style={styles.badgeText}>{thread.unread_count}</Text>
            </View>
          )}
        </View>
        <View style={styles.rowMeta}>
          <Text style={styles.metaProvider} numberOfLines={1}>
            {providerLabel(thread)}
          </Text>
          <Text style={styles.metaDate}>{formatDate(thread.last_message_at)}</Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

export default function ThreadsScreen({
  onOpenThread,
  onOpenContacts,
  onOpenSettings,
}: Props) {
  const { state, source, selectSource, load, loadMore, refresh, applyMessage } =
    useThreads();
  const { state: sourcesState, load: loadSources } = useSources();
  const insets = useSafeAreaInsets();

  React.useEffect(() => {
    load();
  }, [load]);

  // The picker is one extra list read; a failure keeps the list unfiltered.
  React.useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const activeProvider =
    source !== null && sourcesState.status === "loaded"
      ? sourcesState.providers.find((provider) => provider.id === source) ?? null
      : null;
  const activeSourceLabel =
    source === null
      ? null
      : activeProvider
        ? providerDisplayName(activeProvider)
        : source;

  // The list stays live while the app is open: message events reorder rows and
  // bump unread badges, an expired cursor triggers refresh (full reload).
  useLiveEvents({ onMessage: applyMessage, onReload: refresh });

  const handleRetry = React.useCallback(() => {
    load();
  }, [load]);

  const handleRefresh = React.useCallback(() => {
    void refresh();
  }, [refresh]);

  const handleLoadMore = React.useCallback(() => {
    if (state.status === "loaded" && state.nextCursor) {
      loadMore(state.nextCursor);
    }
  }, [state, loadMore]);

  return (
    <View
      testID="threads-screen"
      style={[
        styles.container,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}
    >
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle} accessibilityRole="header">
          Threads
        </Text>
        <View style={styles.headerActions}>
          <TouchableOpacity
            onPress={handleRefresh}
            testID="refresh-button"
            accessibilityRole="button"
            accessibilityLabel="Refresh threads"
            style={styles.headerBtn}
          >
            <Text style={styles.headerBtnText}>Refresh</Text>
          </TouchableOpacity>
          {onOpenContacts ? (
            <TouchableOpacity
              onPress={onOpenContacts}
              testID="contacts-button"
              accessibilityRole="button"
              accessibilityLabel="Contacts"
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnText}>Contacts</Text>
            </TouchableOpacity>
          ) : null}
          {onOpenSettings ? (
            <TouchableOpacity
              onPress={onOpenSettings}
              testID="settings-button"
              accessibilityRole="button"
              accessibilityLabel="Gateway settings"
              style={styles.headerBtn}
            >
              <Text style={styles.headerBtnText}>Settings</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Source filter (IRISC-40): active source stays named above the strip */}
      <SourceFilterBar
        sourcesState={sourcesState}
        source={source}
        onSelect={selectSource}
      />

      {/* Loading */}
      {state.status === "loading" && (
        <View style={styles.center} testID="loading-indicator">
          <ActivityIndicator size="large" color="#6366f1" />
          <Text style={styles.loadingText}>Loading threads…</Text>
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

      {/* Empty — a filtered empty result names the source and can clear it */}
      {state.status === "loaded" && state.threads.length === 0 && (
        <View style={styles.center} testID="empty-view">
          {source !== null ? (
            <>
              <Text style={styles.emptyText} testID="empty-filter-message">
                {`No threads in ${activeSourceLabel}.`}
              </Text>
              <Text style={styles.emptySubtext}>
                This source has no conversations yet.
              </Text>
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => selectSource(null)}
                testID="empty-clear-filter"
                accessibilityRole="button"
              >
                <Text style={styles.retryText}>Show all threads</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.emptyText}>No threads found</Text>
              <Text style={styles.emptySubtext}>
                Check your Iris instance for conversations.
              </Text>
            </>
          )}
        </View>
      )}

      {/* Thread list — FlatList without onEndReached for browser-first pilot.
          Explicit Load More button avoids infinite auto-fetch against fixtures. */}
      {state.status === "loaded" && state.threads.length > 0 && (
        <FlatList
          data={state.threads}
          keyExtractor={(item) => `${item.provider_instance}:${item.id}`}
          renderItem={({ item }) => (
            <ThreadRow thread={item} onPress={onOpenThread} />
          )}
          testID="threads-list"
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
  headerActions: {
    flexDirection: "row",
    gap: 8,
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
  filterArea: {
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
    paddingBottom: 10,
    backgroundColor: "#0f172a",
  },
  filterSummary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  filterSummaryText: {
    color: "#94a3b8",
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  clearBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    marginLeft: 8,
  },
  clearBtnText: {
    color: "#818cf8",
    fontSize: 12,
    fontWeight: "600",
  },
  filterError: {
    color: "#f87171",
    fontSize: 12,
    paddingHorizontal: 20,
    paddingTop: 6,
  },
  filterStrip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  chip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    marginRight: 8,
    maxWidth: 220,
  },
  chipActive: {
    backgroundColor: "#6366f1",
    borderColor: "#6366f1",
  },
  chipText: {
    color: "#94a3b8",
    fontSize: 12,
    fontWeight: "500",
  },
  chipTextActive: {
    color: "#fff",
    fontWeight: "700",
  },
  groupLabel: {
    color: "#475569",
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    marginRight: 8,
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
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 4,
  },
  rowTitle: {
    flex: 1,
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "600",
  },
  badge: {
    backgroundColor: "#6366f1",
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
    marginLeft: 8,
  },
  badgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "700",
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
  metaDate: {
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
