'use strict';

// Synthetic /contacts data and the contact-ID cursor pager shared by the
// gateway-shaped Playwright fixture and the unit tests.
//
// `/contacts` pages exactly the way Iris documents `list_contacts`
// (`api/operations.yaml:42-56`): contacts are ordered by display_name
// (`Option<String>`: absent sorts before any value), then source, source_id
// and id; the cursor is a contact UUID and returns the contacts after that id
// in that deterministic order; an unknown or malformed cursor is a 400, as in
// `crates/iris-server/src/routes.rs` (`list_contacts`, `contacts_after_cursor`).
//
// The synthetic set: 25 contacts, one with a null display name (exercises the
// absent-name ordering and the UI fallback), two sharing "Shared Team" across
// different sources (exercises the multi-key tie-break). Page 1 is 20 rows,
// page 2 is the short final 5.

const { normalizeUuid } = require('./thread-paging');

const UUID_SUFFIX = (n) => n.toString(16).padStart(12, '0');

/**
 * @typedef {{
 *   id: string,
 *   source: string,
 *   provider_instance: string,
 *   source_id: string,
 *   display_name: string | null,
 *   avatar_url: string | null,
 *   metadata: unknown,
 * }} FixtureContact
 */

/**
 * @param {number} i
 * @returns {FixtureContact}
 */
const makeContact = (i) => {
  const source = i % 2 === 0 ? 'gmail' : 'imap';
  return {
    id: `6f1a2b3c-4d5e-4f60-8a9b-${UUID_SUFFIX(i)}`,
    source,
    provider_instance:
      source === 'gmail' ? 'pilot@example.invalid' : 'imap@example.invalid',
    source_id: `contact-${String(i).padStart(2, '0')}`,
    display_name: i === 0 ? null : i === 10 || i === 11 ? 'Shared Team' : `Contact ${String(i).padStart(2, '0')}`,
    avatar_url: null,
    metadata: null,
  };
};

/**
 * Rust `Option<String>` ordering: None before Some, then byte-wise string
 * comparison (ASCII test data keeps JS `<` equivalent).
 *
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @returns {number}
 */
function compareOptionString(a, b) {
  const aNone = a === null || a === undefined;
  const bNone = b === null || b === undefined;
  if (aNone || bNone) return aNone === bNone ? 0 : aNone ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Iris ordering: display_name asc (nulls first), then source, source_id, id.
 *
 * @param {FixtureContact[]} contacts
 * @returns {FixtureContact[]}
 */
function sortContacts(contacts) {
  return [...contacts].sort(
    (a, b) =>
      compareOptionString(a.display_name, b.display_name) ||
      compareOptionString(a.source, b.source) ||
      compareOptionString(a.source_id, b.source_id) ||
      compareOptionString(a.id, b.id)
  );
}

const CONTACTS_ALL = sortContacts(Array.from({ length: 25 }, (_, i) => makeContact(i)));
const CONTACTS_PAGE1 = CONTACTS_ALL.slice(0, 20);
const CONTACTS_PAGE2 = CONTACTS_ALL.slice(20);

/**
 * @typedef {{ status: 200, contacts: FixtureContact[] }
 *   | { status: 400, error: string }} PagedContacts
 */

/**
 * @param {FixtureContact[]} contacts
 * @param {string | null | undefined} cursor
 * @param {number | null | undefined} limit already-parsed limit (null = all)
 * @returns {PagedContacts}
 */
function pageContacts(contacts, cursor, limit) {
  let page = sortContacts(contacts);
  if (cursor !== null && cursor !== undefined && cursor !== '') {
    const id = normalizeUuid(cursor);
    if (id === null) {
      return { status: 400, error: 'contact cursor must be a UUID' };
    }
    const index = page.findIndex((contact) => normalizeUuid(contact.id) === id);
    if (index === -1) {
      return { status: 400, error: `contact cursor not found: ${id}` };
    }
    page = page.slice(index + 1);
  }
  if (limit !== null && limit !== undefined) {
    page = page.slice(0, limit);
  }
  return { status: 200, contacts: page };
}

module.exports = {
  makeContact,
  compareOptionString,
  sortContacts,
  CONTACTS_ALL,
  CONTACTS_PAGE1,
  CONTACTS_PAGE2,
  pageContacts,
};
