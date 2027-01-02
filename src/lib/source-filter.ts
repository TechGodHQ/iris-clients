/**
 * The active threads source filter (IRISC-40).
 *
 * Kept in module memory, not device storage: going back from a thread returns
 * to the same filtered list (the screen may remount), while an app restart
 * starts unfiltered — remembering the filter across restarts is a non-goal of
 * the ticket. `null` means "All".
 */
import type { IrisMessage } from "../types/message";

let selectedSource: string | null = null;

/** Normalizes an empty/undefined instance id to the unfiltered state. */
export function normalizeSource(providerInstance: string | null | undefined): string | null {
  return typeof providerInstance === "string" && providerInstance.length > 0
    ? providerInstance
    : null;
}

export function getSelectedSource(): string | null {
  return selectedSource;
}

export function setSelectedSource(providerInstance: string | null | undefined): void {
  selectedSource = normalizeSource(providerInstance);
}

/**
 * How a live message event relates to the active source filter (IRISC-40).
 *
 * - `match`       — unfiltered, or the event names the active instance.
 * - `other`       — the event names a different instance; it belongs to
 *                   another source and must not touch the narrowed view.
 * - `unknown`     — the record carries no owning instance. It cannot be
 *                   attributed, so a filtered view must refresh through its
 *                   filtered read instead of dropping the event or letting it
 *                   leak into the narrowed list.
 */
export type MessageSourceMatch = "match" | "other" | "unknown";

export function classifyMessageSource(
  message: IrisMessage,
  source: string | null
): MessageSourceMatch {
  if (source === null) return "match";
  if (message.providerInstance === "") return "unknown";
  return message.providerInstance === source ? "match" : "other";
}

/** Test-only: drop the remembered selection between cases. */
export function resetSelectedSource(): void {
  selectedSource = null;
}
