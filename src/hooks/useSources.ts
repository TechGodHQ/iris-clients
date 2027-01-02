/**
 * Configured provider instances for the threads source filter (IRISC-40).
 *
 * One list read through the generated SDK's `listProviders()`. A failure is
 * deliberately non-fatal: the threads list keeps working unfiltered and the
 * screen shows a local message instead of the picker.
 */
import { useState, useCallback } from "react";
import { fetchProviderList } from "../lib/iris-api";
import type { IrisProvider } from "../types/provider";

export type SourcesState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; providers: IrisProvider[] }
  | { status: "error"; message: string };

export const SOURCES_UNAVAILABLE_MESSAGE =
  "Sources unavailable — showing all threads.";

export function useSources() {
  const [state, setState] = useState<SourcesState>({ status: "idle" });

  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const providers = await fetchProviderList();
      setState({ status: "loaded", providers });
    } catch {
      // Local text only; remote response bodies never enter UI diagnostics.
      setState({ status: "error", message: SOURCES_UNAVAILABLE_MESSAGE });
    }
  }, []);

  return { state, load };
}
