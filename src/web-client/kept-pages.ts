import { z } from "zod"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { asked, databaseOpener, done } from "./indexed-db"

/**
 * The newest page of the last few Threads this browser read, kept in IndexedDB by account, so the next visit draws a
 * Thread the moment it's opened, with "Syncing…", while its owner's answer is on its way (`previewKeptPage`). A phone
 * ends a Home Screen app it isn't showing often, so most opens are a cold start that holds nothing in memory, and the
 * owner's answer crosses the gateway to a Mac and back. Only what this browser already read is kept, as it reads it:
 * nothing is read or followed to fill it. Signing out forgets it.
 */
const STORED = { name: "mako-pages", version: 1, pages: "pages" } as const
/** How many Threads' pages are kept per account: the ones read last. */
const PAGES_KEPT = 8

const PageKey = z.tuple([z.string(), z.string(), z.string(), z.number()])

interface KeptPage {
  key: z.infer<typeof PageKey>
  account: string
  page: LiveSnapshot
}

/** A browser that refuses IndexedDB (a private window) keeps nothing: a Thread opens from its owner. */
const open = databaseOpener(STORED.name, STORED.version, (db) => {
  if (!db.objectStoreNames.contains(STORED.pages)) db.createObjectStore(STORED.pages, { keyPath: "key" }).createIndex("account", "account")
})

/** Only the timestamp varies. A legacy string key has no owner, so it can never supply a preview. */
function pageRange(account: string, conversation: string, owner: string): IDBKeyRange {
  return IDBKeyRange.bound([account, conversation, owner, 0], [account, conversation, owner, Infinity])
}

export async function keptPage(account: string, conversation: string, owner: string): Promise<LiveSnapshot | undefined> {
  const db = await open()
  if (!db) return undefined
  const store = db.transaction(STORED.pages).objectStore(STORED.pages)
  const kept = await asked<KeptPage | undefined>(store.get(pageRange(account, conversation, owner)))
  return kept?.page.session.id === conversation ? kept.page : undefined
}

/** Prune by key in the same transaction. Reading the values here used to clone eight transcripts on every save. */
export async function keepPage(account: string, page: LiveSnapshot, owner: string): Promise<void> {
  const db = await open()
  if (!db) return
  const write = db.transaction(STORED.pages, "readwrite")
  const store = write.objectStore(STORED.pages)
  store.delete(pageRange(account, page.session.id, owner))
  const keys = await asked(store.index("account").getAllKeys(account))
  const others: { key: IDBValidKey; at: number }[] = []
  for (const key of keys) {
    const parsed = PageKey.safeParse(key)
    if (parsed.success) others.push({ key, at: parsed.data[3] })
    else store.delete(key)
  }
  others.sort((left, right) => right.at - left.at)
  for (const old of others.slice(PAGES_KEPT - 1)) store.delete(old.key)
  const at = Math.max(Date.now(), (others[0]?.at ?? 0) + 1)
  store.put({ key: [account, page.session.id, owner, at], account, page } satisfies KeptPage)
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
