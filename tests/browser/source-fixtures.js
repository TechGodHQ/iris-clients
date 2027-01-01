'use strict';

// Synthetic provider instances, their threads and their messages for the
// source-filter acceptance tests (IRISC-40).
//
// The default fixture dataset (thread-paging.js) stays untouched so the
// existing suites keep their exact expectations. This module supplies a second
// dataset with two email instances plus one Telegram instance, a mailbox with
// no threads, and one thread id that exists in two mailboxes (IRIS-105) so the
// client must carry `provider_instance` when it opens or answers a thread.
//
// The gateway fixture selects the dataset with POST /__fixture/dataset.

const WORK = 'work@example.invalid';
const SHOP = 'shop@example.invalid';
const TELEGRAM = 'telegram-main';
const ARCHIVE = 'archive@example.invalid';

/** ProviderDescriptor shapes as Iris returns them (no credentials or hosts). */
const SOURCES = [
  {
    id: WORK,
    name: 'Work mail',
    provider_type: 'email',
    capabilities: ['send', 'attachments'],
  },
  {
    id: SHOP,
    name: 'Shop mail',
    provider_type: 'email',
    capabilities: ['send'],
  },
  {
    id: TELEGRAM,
    name: 'Telegram',
    provider_type: 'telegram',
    capabilities: ['send', 'media'],
  },
  {
    id: ARCHIVE,
    name: 'Archive mail',
    provider_type: 'email',
    capabilities: ['send'],
  },
];

/** Thread id held by both Work and Shop mailboxes (IRIS-105). */
const DUAL_THREAD_ID = '550e8400-e29b-41d4-a716-00000000d001';

const SENDER_IDS = {
  [WORK]: '8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607101',
  [SHOP]: '8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607102',
  [TELEGRAM]: '8b1d4a40-1b0e-4c1e-9c3b-4d2e5f607103',
};

function senderFor(providerInstance) {
  return {
    id: SENDER_IDS[providerInstance],
    source: providerInstance === TELEGRAM ? 'telegram' : 'email',
    provider_instance: providerInstance,
    source_id: `synthetic-${providerInstance}`,
    display_name:
      providerInstance === WORK
        ? 'Work Sender'
        : providerInstance === SHOP
          ? 'Shop Sender'
          : 'Telegram Sender',
    avatar_url: null,
    metadata: null,
  };
}

/** Unique synthetic thread id: provider letter + index keeps ids UUID-shaped. */
function threadId(providerKey, index) {
  return `660e8400-e29b-41d4-a716-${providerKey}${String(index).padStart(11, '0')}`;
}

function makeThreads({ providerInstance, providerKey, source, count, baseMs, firstId }) {
  return Array.from({ length: count }, (_, i) => ({
    id: i === 0 && firstId ? firstId : threadId(providerKey, i),
    source,
    provider_instance: providerInstance,
    title:
      providerInstance === WORK
        ? `Work thread ${i}`
        : providerInstance === SHOP
          ? `Shop thread ${i}`
          : `Telegram thread ${i}`,
    // Distinct timestamps keep the cursor contract unambiguous.
    last_message_at: new Date(baseMs - i * 60 * 60 * 1000).toISOString(),
    unread_count: i % 5 === 0 ? 1 : 0,
  }));
}

// Two pages at the 20-row page size for every non-empty instance.
const WORK_THREADS = makeThreads({
  providerInstance: WORK,
  providerKey: 'a',
  source: 'email',
  count: 22,
  baseMs: Date.UTC(2026, 10, 20, 10, 0, 0),
  firstId: DUAL_THREAD_ID,
});
const SHOP_THREADS = makeThreads({
  providerInstance: SHOP,
  providerKey: 'b',
  source: 'email',
  count: 21,
  baseMs: Date.UTC(2026, 10, 18, 10, 0, 0),
  firstId: DUAL_THREAD_ID,
});
const TELEGRAM_THREADS = makeThreads({
  providerInstance: TELEGRAM,
  providerKey: 'c',
  source: 'telegram',
  count: 21,
  baseMs: Date.UTC(2026, 10, 19, 10, 0, 0),
});

const THREADS_BY_SOURCE = new Map([
  [WORK, WORK_THREADS],
  [SHOP, SHOP_THREADS],
  [TELEGRAM, TELEGRAM_THREADS],
  [ARCHIVE, []],
]);

const ALL_THREADS = [...WORK_THREADS, ...SHOP_THREADS, ...TELEGRAM_THREADS];

function makeMessages(providerInstance, thread, index) {
  const bodyPrefix =
    providerInstance === WORK
      ? 'Work message'
      : providerInstance === SHOP
        ? 'Shop message'
        : 'Telegram message';
  const base = Date.parse(thread.last_message_at);
  return Array.from({ length: 3 }, (_, i) => ({
    id: `770e8400-e29b-41d4-a716-${providerInstance === WORK ? 'a' : providerInstance === SHOP ? 'b' : 'c'}${String(index * 10 + i).padStart(11, '0')}`,
    thread_id: thread.id,
    source: thread.source,
    source_id: `synthetic-${providerInstance}-${index}-${i}`,
    sender: senderFor(providerInstance),
    kind: 'text',
    body: `${bodyPrefix} ${index} #${i}`,
    attachments: [],
    timestamp: new Date(base + (i + 1) * 60_000).toISOString(),
    is_outbound: false,
    provider_instance: providerInstance,
    metadata: null,
  }));
}

/** `${providerInstance}|${threadId}` -> synthetic messages. */
const MESSAGES_BY_SOURCE_THREAD = new Map();
for (const source of [WORK, SHOP, TELEGRAM]) {
  THREADS_BY_SOURCE.get(source).forEach((thread, index) => {
    MESSAGES_BY_SOURCE_THREAD.set(
      `${source}|${thread.id}`,
      makeMessages(source, thread, index)
    );
  });
}

/** Every instance id that holds this thread id (the dual-mailbox case). */
function ownersOfThread(id) {
  return [WORK, SHOP, TELEGRAM].filter((source) =>
    THREADS_BY_SOURCE.get(source).some((thread) => thread.id === id)
  );
}

/** Messages for one exact (instance, thread) pair, or null when unowned. */
function messagesFor(providerInstance, id) {
  const key = `${providerInstance}|${id}`;
  return MESSAGES_BY_SOURCE_THREAD.get(key) || null;
}

module.exports = {
  SOURCES,
  WORK,
  SHOP,
  TELEGRAM,
  ARCHIVE,
  DUAL_THREAD_ID,
  THREADS_BY_SOURCE,
  ALL_THREADS,
  MESSAGES_BY_SOURCE_THREAD,
  ownersOfThread,
  messagesFor,
};
