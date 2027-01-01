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
 * Whether a live message event may touch the visible list under `source`
 * (IRISC-40): with a filter active, only events naming that exact instance
 * qualify. An event with no instance cannot be attributed and is ignored while
 * filtered — the alternative would leak another source's message into the
 * narrowed list.
 */
export function messageMatchesSource(
  message: IrisMessage,
  source: string | null
): boolean {
  if (source === null) return true;
  return message.providerInstance === source;
}

/** Test-only: drop the remembered selection between cases. */
export function resetSelectedSource(): void {
  selectedSource = null;
}
