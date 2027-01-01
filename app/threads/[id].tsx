/**
 * Thread route: /threads/[id] (IRISC-14).
 *
 * The row on the threads list pushes this route with the thread id and its
 * title; Back returns to the list. The screen owns its own loading, empty and
 * error states, matching the list screen.
 */
import React from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import ThreadMessagesScreen from "../../src/components/ThreadMessagesScreen";

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default function ThreadRoute() {
  const params = useLocalSearchParams<{
    id?: string;
    title?: string;
    provider_instance?: string;
  }>();
  const router = useRouter();
  const threadId = firstParam(params.id);
  const threadTitle = firstParam(params.title);
  // The exact instance the row belonged to (IRISC-40); empty on legacy rows.
  const providerInstance = firstParam(params.provider_instance);

  const handleBack = React.useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  }, [router]);

  return (
    <ThreadMessagesScreen
      key={`${providerInstance}:${threadId || "missing"}`}
      threadId={threadId}
      threadTitle={threadTitle || null}
      providerInstance={providerInstance}
      onBack={handleBack}
    />
  );
}
