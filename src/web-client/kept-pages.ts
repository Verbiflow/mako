import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"

/**
 * The newest page of the last few Threads this browser read, kept in IndexedDB by account, so the next visit draws a
 * Thread the moment it's opened, with "Syncing…", while its owner's answer is on its way (`previewKeptPage`). A phone
 * ends a Home Screen app it isn't showing often, so most opens are a cold start that holds nothing in memory, and the
 * owner's answer crosses the gateway to a Mac and back. Only what this browser already read is kept, as it reads it:
 * nothing is read or followed to fill it. Signing out forgets it.
 */
const STORED = { name: "mako-pages", version: 1, pages: "pages" } as const
/** How many Threads' pages are kept per account: the ones read last. */
export const PAGES_KEPT = 8

interface KeptPage {
  key: string
  account: string
  at: number
  page: LiveSnapshot
}

let opened: Promise<IDBDatabase | null> | undefined

function open(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    if (!("indexedDB" in globalThis)) return resolve(null)
    const request = indexedDB.open(STORED.name, STORED.version)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORED.pages)) db.createObjectStore(STORED.pages, { keyPath: "key" }).createIndex("account", "account")
    }
    request.onsuccess = () => resolve(request.result)
    // A browser that refuses it (a private window) keeps nothing: a Thread opens from its owner, as before.
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
  return opened
}

const keyOf = (account: string, conversation: string) => `${account}:${conversation}`

/** The page kept of `conversation` for `account`, if any. */
export async function keptPage(account: string, conversation: string): Promise<LiveSnapshot | undefined> {
  const db = await open()
  if (!db) return undefined
  const kept = await asked<KeptPage | undefined>(db.transaction(STORED.pages).objectStore(STORED.pages).get(keyOf(account, conversation))).catch(() => undefined)
  return kept?.page.session.id === conversation ? kept.page : undefined
}

/** Keeps `page` as its conversation's newest for `account`, and lets go of the oldest past `PAGES_KEPT`. */
export async function keepPage(account: string, page: LiveSnapshot): Promise<void> {
  const db = await open()
  if (!db) return
  const write = db.transaction(STORED.pages, "readwrite")
  const store = write.objectStore(STORED.pages)
  store.put({ key: keyOf(account, page.session.id), account, at: Date.now(), page } satisfies KeptPage)
  const all = await asked<KeptPage[]>(store.index("account").getAll(account))
  for (const old of all.sort((left, right) => right.at - left.at).slice(PAGES_KEPT)) store.delete(old.key)
  await done(write)
}

/** Forgets every page kept for `account`: it signed out of this browser. */
export async function forgetPages(account: string): Promise<void> {
  const db = await open()
  if (!db) return
  const write = db.transaction(STORED.pages, "readwrite")
  const store = write.objectStore(STORED.pages)
  for (const key of await asked<IDBValidKey[]>(store.index("account").getAllKeys(account))) store.delete(key)
  await done(write)
}

function asked<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error("IndexedDB refused a read"))
  })
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB refused a write"))
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB dropped a write"))
  })
}
