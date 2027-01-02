/**
 * Pure state transitions for live Message events (IRISC-10).
 *
 * Kept free of React and the generated SDK so the event handling rules can be
 * unit-tested directly: a message event reorders the thread list/updates its
 * unread badge, appends to the open thread window, and never duplicates or
 * moves a timestamp backwards.
 */
import type { IrisThread } from "../types/thread";
import type { IrisMessage } from "../types/message";

/**
 * Which visible row one message event belongs to (IRISC-40).
 *
 * Two configured mailboxes can hold the same thread id, so an event that names
 * its owning instance must update only that instance's row; a legacy record
 * with no instance keeps the id-only match.
 */
export function matchesThread(thread: IrisThread, message: IrisMessage): boolean {
  if (thread.id !== message.threadId) return false;
  if (message.providerInstance === "" || thread.provider_instance === "") {
    return true;
  }
  return thread.provider_instance === message.providerInstance;
}

/**
 * Apply one live Message event to the loaded thread page.
 *
 * - A known thread moves to its `last_message_at` position (Iris orders the
 *   list newest-first) and an inbound message increments its unread badge;
 *   the timestamp never moves backwards on a replayed/older event.
 * - An unknown thread means the page is stale (a new thread was created), so
 *   the caller performs a silent first-page refresh; null signals that.
 */
export function applyMessageToThreadList(
  threads: IrisThread[],
  message: IrisMessage
): IrisThread[] | null {
  const index = threads.findIndex((thread) => matchesThread(thread, message));
  if (index === -1) return null;

  const current = threads[index];
  const currentMs = new Date(current.last_message_at).getTime();
  const messageMs = new Date(message.timestamp).getTime();
  const updated: IrisThread = {
    ...current,
    last_message_at:
      messageMs > currentMs ? message.timestamp : current.last_message_at,
    unread_count: message.isOutbound
      ? current.unread_count
      : current.unread_count + 1,
  };
  const next = [
    ...threads.slice(0, index),
    updated,
    ...threads.slice(index + 1),
  ];
  // Same visible order as Iris list_threads: last_message_at DESC; Array.sort
  // is stable, so equal timestamps keep their existing relative order.
  next.sort(
    (a, b) =>
      new Date(b.last_message_at).getTime() -
      new Date(a.last_message_at).getTime()
  );
  return next;
}

/**
 * Apply one live Message event to an open thread window.
 *
 * Only the open thread is affected; a duplicate id (a replayed event or the
 * echo of a message this app sent) leaves the array untouched. The window
 * stays oldest-to-newest, matching the paged view.
 */
export function applyLiveMessage(
  messages: IrisMessage[],
  message: IrisMessage,
  threadId: string
): IrisMessage[] {
  if (message.threadId !== threadId) return messages;
  if (messages.some((existing) => existing.id === message.id)) return messages;
  return [...messages, message].sort(
    (a, b) =>
      new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
